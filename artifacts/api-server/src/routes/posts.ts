import { randomUUID } from 'node:crypto';
import composerUploadsRouter, { COMPOSER_OPERATION_RE, reserveComposerUpload, finishComposerUpload, cleanComposerUpload, commitComposerPost } from './composerUploads.js';
import { sealRecordingUpload } from '../services/stamps/recordingCapture.js';
import { filterCurrentPostAuthors } from '../lib/postAuthorAudience.js';
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { logger as rootLogger } from "../lib/logger";
import { enrichSpans } from "../lib/enrichSpans";
import { linkOutcomeSignal } from "../compass/CompassOutcomeEngine";

const postsLogger = rootLogger.child({ route: "posts" });
import { nameVisibilitySet, sanitizeIdentity, presentedName } from "../lib/publicIdentity";
import { recordTrustEvent } from "../services/trust/TrustEventService.js";
import { carriesPlace, decisionNeeded, leftAfterMeters, newPostMode, waitingColumns, wordsWithoutGem } from "../lib/delayedPosting.js"; import { hidesItsTown, afterRelease, awardVerifiedCity, tellMentioned } from "../lib/postReleaseEffects.js"; import { hiddenByModerator } from "../lib/postRejection.js"; import { decidePostReadable, isPostPublished, needsTripMembershipCheck, needsFollowerCheck } from "../lib/postVisibility.js"; import { isExcluded, readPairExclusion } from "../lib/exclusionSet.js";
import {
  requireUser,
  sendError,
  isAcceptedTripMember, isLiveTripMember,
  tripExists,
} from "../lib/http";
import {
  createPostSchema,
  updatePostSchema,
  listPostsQuerySchema,
  locationPrivacyPatchSchema,
  sensitivityLevel,
  // defaultPrivacyMode is asked by lib/delayedPosting
  geofenceRadius,
  safeLocationLabel,
  mapPublicPost,
  type LocationPrivacyMode,
} from "../lib/postSchemas"; import { postMediaForViewer } from "../lib/postPlaceDisclosure.js"; import { withPlaceWords } from "../lib/postPlaceWordRead.js"; import { exactPlaceHiddenOf, placeOfNewPost, PLACE_SETTINGS_UNREAD } from "../lib/newPostPlace.js";
import { verifyLocation, shouldCreatePostcard } from "../lib/locationVerify";
import {
  loadGemPlaceContext,
  gemCeilingAtPlace,
  coarsenMediaLocation,
  UNDETERMINED_GEM_CEILING,
  type GemPlaceContext,
} from "../lib/mediaLocationVisibility";
import { upsertCityStamp } from "../lib/stampHelper";
import type { SupabaseClient } from "@supabase/supabase-js";
import { awardStamp } from "../services/passport/StampAwardEngine.js";
import { placelessAward, FIRST_POSTCARD_STAMP_LOCATION_TEXT } from "../services/passport/nonPresenceStampAwards.js";
import { evaluateAndAwardCriteria } from "../lib/stamps/criteria/index.js";
import { getServiceClient } from "../lib/supabase"; import { removeFromOwnCollections } from "../lib/collectionUnfile.js";
import { POST_STAMP_TYPES, countPostStamps, readStampedPostIds } from "../lib/postStamps.js"; import { stampEntity, unstampEntity } from "../services/stamps/ContentStampService.js"; import { recountPostCounter, loadPostEngagement, UNKNOWN_POST_ENGAGEMENT, type PostEngagement } from "../lib/postCounters.js"; import { FailedSources, readWhole, readWholeColumn, afterKey, asResult } from "../lib/feedReads.js"; // census-media §47: counts exact, never stamped or served over a failed read
import { stampOverlayCol, feedVariantCol } from "../lib/postMediaOverlay";
import { checkRateLimit } from "../lib/rateLimit";
import { writePulseGeoTag } from "../services/location/PulseGeoTagService";
import { processTagging } from "../services/tagging/TaggingService.js";
import { recordActivityEvent } from "../compass/CompassActiveUserRewardEngine.js";
import { invalidate as invalidateCompassCache } from "../compass/CompassCacheEngine.js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js";
import { notifyPostLiked, notifyPostCommented, notifyCommentReplied } from "../services/notifications/socialActivityNotifier.js";
import { isKillSwitchEngaged, killSwitchStateUnknown, KILL_SWITCH_UNKNOWN_MESSAGE } from '../lib/featureFlags.js';
import { processImage, makeThumbnail, makeFeedVariant, computePHash } from "../lib/mediaProcessing.js";
import { stripVideoLocationMetadata, probeVideoContainer, probedDurationSeconds } from "../lib/videoMetadata.js";
import { hidePostForViewer } from "../lib/postHide.js";
import {
  guardUploadRequest,
  verifyUploadedBytes,
  ALLOWED_MEDIA_MIME,
} from "../lib/mediaPipeline.js";
import { recordMediaAssetDetailed, capturedAtFromImageBytes, capturedAtFromPhotoMetadata, recordPostMediaAttachments, MEDIA_SOURCE_UNDECLARED } from "../lib/mediaAssets.js";
import { resolvePostPlace, syncPostPlace, withdrawPostPlace } from "../lib/places/postPlace.js"; import { roundedPointSlackMeters } from "../lib/phonePosition.js";
import { classifyBuckets, incrementBucketCounts } from "../lib/places/bucketClassifier.js";
import { ensurePlaceDay, isEligiblePlaceDayPost } from "../lib/places/placeDays.js";
import { detectAndStoreLanguage, invalidateContentTranslations } from "../services/contentTranslation.js";

const router = Router();
router.use(composerUploadsRouter);

const STORAGE_BUCKET = "post-media";
// Inbound size caps and the MIME allowlist moved to lib/mediaPipeline.ts
// (MEDIA_SIZE_LIMITS, ALLOWED_MEDIA_MIME), shared with the postcard signed-URL
// transport. They are a different thing from MAX_IMAGE_DIM in
// mediaProcessing.ts, which caps what the server KEEPS after re-encoding rather
// than what it accepts; the reasoning for the 15 MB figure moved with it.

/* ===========================================================================
 * POST /media/upload  — authenticated media upload proxied through API server
 * ===========================================================================
 * Client sends raw binary body with Content-Type = MIME type.
 * Server uses service-role key to upload to Supabase Storage, bypassing RLS.
 * Files stored at post-media/{userId}/{timestamp}.{ext}.
 * Returns { url, path }.
 */
router.post(
  "/media/upload",
  // Authenticate BEFORE the body is read, then read it BOUNDED (census-media §28.7): an
  // unauthenticated caller could stream an unbounded body into memory before either.
  async (req, res, next) => { const auth = await requireUser(req, res); if (!auth) return; if (!(await admitUploadBeforeBody(req, res, auth.user.id))) return; (req as any).uploadAuth = auth; next(); },
  collectBody(Math.max(...Object.values(MEDIA_SIZE_LIMITS))), // the largest per-kind ceiling; verifyUploadedBytes applies the real kind's below
  // (collectBody answers 400 and destroys the stream the moment the ceiling is passed)
  // The handler reuses the identity established above; it does not authenticate twice.
  async (req, res) => {
    const auth = (req as any).uploadAuth as Awaited<ReturnType<typeof requireUser>>;
    if (!auth) return;
    const { user } = auth;

    const sc = getServiceClient();
    if (!sc) { sendError(res, "server_not_configured", "Storage not configured"); return; }

    // Kill switch + per-user upload budget, from lib/mediaPipeline so this
    // transport and the postcard signed-URL transport share one policy and one
    // rate-limit bucket — switching endpoint does not buy a fresh allowance.
    const guard: Awaited<ReturnType<typeof guardUploadRequest>> = (req as any).uploadGuard; // §28.10: decided BEFORE the body was read, once (was: const guard = await guardUploadRequest(sc, user.id);)
    if (!guard.ok) {
      if (guard.failure.code === "rate_limited") {
        res.setHeader("Retry-After", Math.ceil(guard.failure.retryAfterMs / 1000).toString());
      }
      sendError(res, guard.failure.code, guard.failure.message);
      return;
    }

    await storeVerifiedMediaUpload(req, res, sc, user, (req as any).rawBody as Buffer, (req.headers["content-type"] ?? "").split(";")[0].trim()); // census-telegraph T223: the one processing path, shared with the resumable message-media session's assemble
  },
);

/**
 * Verify, process (EXIF/GPS strip, orientation, thumbnail + feed variant; video
 * location scrub and probe), store and record ONE uploaded media object, and
 * answer with /media/upload's 201 shape. Extracted unchanged from the
 * /media/upload handler so the resumable message-media transport
 * (routes/messageMediaTransport.ts) stores assembled bytes through exactly the
 * same path — no second, weaker pipeline.
 */
export async function storeVerifiedMediaUpload(req: any, res: any, sc: any, user: { id: string }, rawBody: Buffer, declaredMime: string, uploadId?: string): Promise<void> {
    const declaredInfo = ALLOWED_MEDIA_MIME[declaredMime];
    if (!declaredInfo) {
      sendError(res, "invalid_payload", `Unsupported media type: ${declaredMime}`);
      return;
    }

    // The bytes decide the real type — the header is untrusted. verifyUploadedBytes
    // folds together the three checks this path used to run inline (non-empty,
    // recognisable, within the ceiling for its REAL kind) and adds one it did
    // not: rejecting a declared/actual KIND mismatch, so a request announcing
    // image/jpeg cannot store a video that every downstream consumer will then
    // treat as a photo.
    const verified = verifyUploadedBytes(rawBody, declaredInfo.mediaType);
    if (!verified.ok) {
      sendError(res, verified.failure.code, verified.failure.message);
      return;
    }
    const sniffed = verified.value;

    let uploadBuf = rawBody;
    let uploadMime = sniffed.mime;
    let uploadExt = sniffed.ext;
    let width: number | null = null;
    let height: number | null = null;
    let thumb: { buffer: Buffer; mime: string } | null = null;
    let feed: { buffer: Buffer; mime: string } | null = null;
    let processed = false;
    let phash: string | null = null;
    // §6 capture time / Wall §16 "two clocks". Read from the RAW bytes, before
    // processImage strips the metadata — after the strip there is nothing left
    // to read. Null for video and for any image without a plausible EXIF date.
    const capturedAt =
      sniffed.kind === "image" ? capturedAtFromPhotoMetadata(req.headers?.['x-photo-captured-at'] ?? req.body?.photoCapturedAt) ?? capturedAtFromImageBytes(rawBody) : null;
    const videoProbe = sniffed.kind === "video" ? probeVideoContainer(rawBody) : null; // §37, measured
    if (sniffed.kind === "image") {
      try {
        // Strip EXIF/GPS + auto-orient + cap dimensions, and build a real
        // server-side thumbnail. Closes the audit's top EXIF/GPS leak.
        const img = await processImage(rawBody, sniffed);
        uploadBuf = img.buffer;
        uploadMime = img.mime;
        uploadExt = img.ext;
        width = img.width;
        height = img.height;
        const t = await makeThumbnail(img.buffer);
        thumb = { buffer: t.buffer, mime: t.mime };
        // Feed-sized derivative. Built from the PROCESSED buffer, so it
        // inherits the EXIF/GPS strip and auto-orient rather than re-deriving
        // them from the raw upload. Fail-soft in the same way the thumbnail is:
        // a missing variant means the client falls back to the original, which
        // is exactly today's behaviour.
        const f = await makeFeedVariant(img.buffer);
        feed = { buffer: f.buffer, mime: f.mime };
        processed = true;
        // Perceptual hash for near-duplicate detection. Computed on the
        // processed (EXIF-stripped, re-encoded) buffer so the hash is stable
        // regardless of orientation or metadata. Fail-soft: a null hash never
        // blocks the upload — the dedup worker skips rows where phash IS NULL.
        phash = await computePHash(img.buffer);
      } catch (err) {
        // FAIL-CLOSED FOR EVERY IMAGE, HEIC INCLUDED.
        //
        // This used to special-case HEIC and store the raw bytes when sharp
        // could not decode them — "documented gap", fail-open by design. It was
        // not merely a gap, it was live: the bundled libvips (8.18.3) links
        // libheif with only the AOM/AV1 codec, no HEVC decoder plugin, so a
        // real iPhone HEIC fails with "Support for this compression format has
        // not been built in" and took this branch EVERY time. `image/heic` is
        // in ALLOWED_MEDIA_MIME and sniffMedia recognises the `heic`/`mif1`
        // brands, so those uploads were stored byte-for-byte — EXIF and GPS
        // intact — by the very code path whose purpose is to remove them.
        //
        // The sibling transport (postcards /complete) already rejects any image
        // it cannot process, with no HEIC exception. Rejecting here makes the
        // two agree: an image whose metadata we cannot strip is not stored.
        req.log.warn({ err, mime: sniffed.mime }, "image processing failed — upload rejected");
        sendError(res, "invalid_payload", "Corrupt or undecodable image file");
        return;
      }
    } else {
      // VIDEO — no transcode tier, but the container still has to give up its
      // capture coordinates (length-preserving in-place scrub, lib/videoMetadata.ts;
      // fail-closed: refused, never stored) — and it STATES its display size and
      // duration (§37), read by lib/videoProbe.ts from these bytes, not the client.
      [width, height] = [videoProbe?.width ?? null, videoProbe?.height ?? null];
      const scrub = stripVideoLocationMetadata(rawBody, sniffed);
      if (!scrub.ok) {
        req.log.warn({ mime: sniffed.mime }, "video location metadata could not be stripped — upload rejected");
        sendError(res, scrub.failure.code, scrub.failure.message);
        return;
      }
      if (scrub.stripped.length > 0) {
        req.log.info({ stripped: scrub.stripped }, "video location metadata stripped");
      }
      uploadBuf = scrub.buffer;
    }

    const operation = req.headers?.['x-composer-operation'];
    if (operation !== undefined && (typeof operation !== 'string' || !COMPOSER_OPERATION_RE.test(operation))) { sendError(res, 'invalid_payload', 'Invalid upload operation.'); return; }
    const captureToken = req.headers?.['x-portava-capture-token'];
    let basePath = operation ? `${user.id}/composer-drafts/${operation}` : `${user.id}/${Date.now()}`; const named = operation === undefined && captureToken === undefined && uploadId !== undefined; if (named) basePath = `${user.id}/${uploadId}`; // finishing one upload twice stores one file
    let path = `${basePath}.${uploadExt}`;
    if (captureToken !== undefined) {
      if (sniffed.kind !== 'video' || !videoProbe?.durationMs || !videoProbe.width || !videoProbe.height) {
        sendError(res,'invalid_payload','A recording stamp requires a readable camera video.'); return;
      }
      try { path = await sealRecordingUpload(sc,user.id,captureToken,uploadBuf,uploadExt); }
      catch { sendError(res,'conflict','This capture session cannot accept this recording.'); return; }
      basePath = path.slice(0,-uploadExt.length-1);
    }

    // A retry after app restart may no longer carry its camera-stamp session.
    // Reuse only this owner's immutable, digest-checked operation path.
    if (operation && captureToken === undefined) {
      const prior = await sc.from('composer_upload_intents').select('storage_paths').eq('id', operation).eq('owner_id', user.id).maybeSingle();
      if (prior.error) { sendError(res, 'db_error', 'Draft upload could not be verified.'); return; }
      const previousPath = prior.data?.storage_paths?.[0];
      if (typeof previousPath === 'string' && previousPath.startsWith(`${user.id}/`) && previousPath.endsWith(`.${uploadExt}`) && isExactObjectPath(STORAGE_BUCKET, previousPath)) {
        path=previousPath; basePath=path.slice(0,-uploadExt.length-1);
      }
    }
    if (operation && !await reserveComposerUpload(sc, user.id, operation, path, uploadBuf)) { sendError(res, 'conflict', 'Draft upload is unavailable.'); return; }
    const store = () => sc.storage
      .from(STORAGE_BUCKET)
      .upload(path, uploadBuf, { contentType: uploadMime, upsert: false }); let { error } = await store(); const again = named && nameTaken(error) && await holdsSameBytes(sc, path, uploadBuf); if (again) error = null; else if (named && nameTaken(error)) { basePath = `${user.id}/${Date.now()}`; path = `${basePath}.${uploadExt}`; ({ error } = await store()); }
    // A retried token can only name this immutable path and its exact stored digest.
    const duplicateCapture = (captureToken !== undefined || operation !== undefined) && (error?.statusCode === '409' || error?.statusCode === 409 || error?.error === 'Duplicate');
    if (error && !duplicateCapture) {
      req.log.error({ err: error, path }, "Storage upload failed");
      sendError(res, "db_error", `Upload failed: ${error.message}`);
      return;
    }

    let thumbnailUrl: string | null = null;
    let thumbnailPath: string | null = null;
    if (thumb) {
      thumbnailPath = `${basePath}.thumb.jpg`;
      const { error: tErr } = await sc.storage
        .from(STORAGE_BUCKET)
        .upload(thumbnailPath, thumb.buffer, { contentType: thumb.mime, upsert: false });
      if (tErr && !((operation || again) && (String(tErr.statusCode) === '409' || tErr.error === 'Duplicate'))) {
        req.log.warn({ err: tErr }, "Thumbnail upload failed — continuing without");
        thumbnailPath = null;
      } else {
        thumbnailUrl = `${STORAGE_BUCKET}/${thumbnailPath}`;
      }
    }

    // Feed variant — same fail-soft contract as the thumbnail. If generation or
    // upload fails, feedUrl stays null and the client uses the original.
    let feedUrl: string | null = null;
    let feedPath: string | null = null;
    if (feed) {
      feedPath = `${basePath}.feed.jpg`;
      const { error: fErr } = await sc.storage
        .from(STORAGE_BUCKET)
        .upload(feedPath, feed.buffer, { contentType: feed.mime, upsert: false });
      if (fErr && !((operation || again) && (String(fErr.statusCode) === '409' || fErr.error === 'Duplicate'))) {
        req.log.warn({ err: fErr }, "Feed-variant upload failed — continuing without");
        feedPath = null;
      } else {
        feedUrl = `${STORAGE_BUCKET}/${feedPath}`;
      }
    }

    if (operation && !await finishComposerUpload(sc, user.id, operation)) { await cleanComposerUpload(sc, user.id, operation, [path, `${basePath}.thumb.jpg`, `${basePath}.feed.jpg`]); sendError(res, 'conflict', 'Draft upload was cancelled.'); return; }
    const mediaRelayUrl = `${STORAGE_BUCKET}/${path}`;

    // Register the canonical asset through the existing flag-gated writer.
    const canonicalWrite = canonicalModerationAtBirth(sc).then(async atBirth => {
      return recordMediaAssetDetailed(sc, { ...atBirth, preserveExisting: Boolean(operation) || again,
      ownerUserId: user.id, sourceType: MEDIA_SOURCE_UNDECLARED, // §6 source: this route receives bytes and a Content-Type, never camera vs library (census-media §35, MD37)
      storageBucket: STORAGE_BUCKET,
      storagePath: path,
      publicUrl: mediaRelayUrl,
      mediaType: sniffed.kind,
      mimeType: uploadMime,
      sizeBytes: uploadBuf.length,
      width,
      height,
      thumbnailPath,
      thumbnailUrl,
      // The §6 clock. Absent before this: both recordMediaAsset call sites
      // omitted the field, so media_assets.captured_at had no writer at all and
      // the Wall's §16 experienceAt could never differ from publishedAt.
      capturedAt,
      durationMs: videoProbe?.durationMs == null ? null : Math.round(videoProbe.durationMs),
    });
    });
    void canonicalWrite.then(async (asset) => {
      if (asset.reused && asset.moderationStatus !== 'limited') return;
      if (operation) {
        const intent = await sc.from('composer_upload_intents').select('state').eq('id', operation).eq('owner_id', user.id).maybeSingle();
        if (intent.error || !intent.data || intent.data.state === 'cancelled') return;
        await runMediaVendorIngest(sc, { assetId: asset.assetId, sourceVersion: asset.assetVersion, bucket: STORAGE_BUCKET, path, mediaType: sniffed.kind, durationMs: videoProbe?.durationMs ?? null }, undefined, { prePublication: intent.data.state !== 'published' });
        return;
      }
      await runMediaVendorIngest(sc, { assetId: asset.assetId, sourceVersion: asset.assetVersion, bucket: STORAGE_BUCKET, path, mediaType: sniffed.kind, durationMs: videoProbe?.durationMs ?? null });
    }).catch(() => { /* The draft response below requires its canonical receipt; legacy writes remain fail-soft. */ });
    // Finish the existing registration before a client can attach the returned
    // key to a Memory. A failed legacy registration still does not claim a
    // canonical receipt; the item writer refuses missing required sources.
    if (!operation) await canonicalWrite.catch(() => undefined);
    if (operation) {
      try {
        const receipt = await canonicalWrite;
        if (!['written', 'written_degraded', 'skipped_flag_off'].includes(receipt.outcome)) { sendError(res, 'degraded_unavailable', 'Upload preparation could not be confirmed. Try again.'); return; }
      } catch { sendError(res, 'degraded_unavailable', 'Upload preparation could not be confirmed. Try again.'); return; }
    }

    // Response stays backward-compatible ({url, path}); new fields are additive.
    // `phash` is included so the client can persist it on the post_media row.
    //
    // `feedUrl` is NULL whenever no variant exists — video, or any upload
    // predating this feature. (An image that fails processing no longer lands
    // here at all: it is rejected above rather than stored unprocessed.) The
    // client must treat null as "use `url`". It must never construct a variant
    // path itself: for every pre-existing post that URL would 404.
    res.status(201).json({
      url: mediaRelayUrl, path, thumbnailUrl, feedUrl, width, height, processed, phash, durationSeconds: probedDurationSeconds(videoProbe), ...(captureToken !== undefined ? {captureAccepted:true} : {}),
    });
}

// Columns returned to clients. NEVER include original_lat/original_lng or
// user_gps_lat/user_gps_lng — those are stored privately and must not leak.
const POST_COLUMNS =
  "id, author_id, trip_id, content, post_reference_id, media_urls, visibility, status, created_at, updated_at, " +
  "location_name, location_city, location_country, " +
  "location_privacy_mode, post_status, " +
  "public_lat, public_lng, public_location_label, geofence_radius_meters, " +
  "publish_after_exit, publish_after_time, publish_eligible_at, published_at, location_sensitivity_level, " +
  "category, save_count, media_count, has_video, primary_media_type, original_language, media_type, media_thumbnail_url"; // 2026-10-24 (video playback): the post's own declared media type and thumbnail, which the client reads when `media` is empty

const POST_MEDIA_FEED_COLUMNS =
  "post_id, id, media_type, public_url, thumbnail_url, duration_seconds, width, height, sort_order, processing_status, moderation_status";

/** Filter and shape post_media rows for public feed consumption.
 *  Excludes non-ready and rejected/flagged items; sorts by sort_order.
 *  Returns snake_case keys to match the post_media column names.
 *
 *  `feed_url` is the 0208 feed-sized derivative and is NULL for every row that
 *  predates 0208, for videos, and for any upload whose derive failed. NULL is
 *  the contract, not a gap: the client renders `feed_url ?? url`. The server
 *  reports existence; the client must never append `.feed.jpg` to `url` itself,
 *  because for every pre-existing row that object does not exist and the
 *  request would 404. `?? null` is load-bearing — when feedVariantCol() finds no
 *  column the key is absent from the row, and this normalises it to explicit
 *  null rather than leaving it `undefined` and dropped from the JSON. */
export function filterPostMedia(items: any[]): Array<Record<string, unknown>> {
  if (!Array.isArray(items)) return [];
  return items
    .filter((m: any) => m.processing_status === "ready" && m.moderation_status !== "rejected" && m.moderation_status !== "flagged")
    .sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((m: any) => ({
      id:                m.id,
      media_type:        m.media_type,
      url:               m.public_url,
      feed_url:          m.feed_url ?? null,
      thumbnail_url:     m.thumbnail_url ?? null,
      duration_seconds:  m.duration_seconds ?? null,
      width:             m.width ?? null,
      height:            m.height ?? null,
      sort_order:        m.sort_order ?? 0,
      processing_status: m.processing_status,
      stamp_overlay:     m.stamp_overlay ?? null,
    }));
}

/**
 * Attach the resolved `media` array to post rows that are returned raw.
 *
 * WHY THIS EXISTS — the shape-B regression (#3585)
 * ------------------------------------------------
 * 2083 made post_media canonical for storage-backed media and STRIPPED those
 * entries out of posts.media_urls. The feed endpoints were converted to read
 * post_media, but the mutation and pending endpoints still returned the raw
 * posts row: `media_urls` now empty, and no `media` key at all.
 *
 * The client's mapPost() reads exactly those two fields, so a storage-backed
 * post came back as `mediaUrls: []` and `media: undefined` — a post model with
 * no media whatsoever. Editing or publishing a post with uploaded photos blanked
 * its tile until the next refetch. Before 2083 the same code worked, because
 * media_urls still carried the storage URL; the strip is what exposed it.
 *
 * So this is not defensive padding — these responses are a render source, and
 * the field they rendered from was deliberately emptied.
 *
 * Never fails the mutation (it has already been committed): a post_media read
 * failure answers `media: null` — unknown, never [] (census-media §47, 2026-10-24) —
 * and a post with no row at all gets its media_urls uploads (storageBackedPostMedia).
 */
async function withPostMedia(sc: any, rows: any[]): Promise<any[]> {
  if (!Array.isArray(rows)) return [];
  const ids = rows.map((r) => r?.id).filter((id): id is string => Boolean(id));
  const byPost: Record<string, any[]> = {}; let unread = false;
  if (ids.length > 0) {
    try {
      const { data, error } = await sc
        .from("post_media")
        .select(POST_MEDIA_FEED_COLUMNS + (await stampOverlayCol(sc)) + (await feedVariantCol(sc)))
        .in("post_id", ids); if (error) unread = true;
      for (const m of (data ?? []) as any[]) {
        (byPost[m.post_id] ??= []).push(m);
      }
    } catch {
      unread = true; /* a thrown read is unread, as a resolved error is */
    }
  }
  // filterPostMedia applies the ready/rejected/flagged rules and the sort, so
  // the projection here is identical to what the feed endpoints emit.
  const fallback = await mediaUrlsFallback(sc, rows, byPost, unread); return rows.map((r) => ({ ...r, media: projectedMedia(r?.id, fallback, unread ? null : filterPostMedia(byPost[r?.id ?? ""] ?? [])) }));
}

/** Single-row convenience wrapper for withPostMedia. */
async function withPostMediaOne(sc: any, row: any): Promise<any> {
  const [out] = await withPostMedia(sc, [row]);
  return out;
}

/**
 * Author-only column set for GET /posts/pending.  Extends POST_COLUMNS with
 * private fields safe to serve exclusively to the post owner:
 *   - location_lat / location_lng — used by the mobile geofence watcher
 *   - venue_name                  — internal venue used for geotag credit
 */
const PENDING_POST_COLUMNS =
  POST_COLUMNS + ", location_lat, location_lng, venue_name";

// ── Hidden-Gem location protection for public post reads (Media v2 P1b) ────────
//
// A post's public_lat/public_lng become the EXACT published coordinate once a
// delayed geotag clears (lib/delayedPostPublisher). If that coordinate sits at /
// near a protected Hidden Gem — or the post is tagged to the gem's canonical
// place — serving it de-anonymizes a location the gem's own guard hides. This
// gate coarsens the public location (coords + labels) ONLY when a gem constrains
// it, so a normal post that intentionally published its exact location is left
// untouched. Fail-closed: if the gem lookup fails, coarsen.

interface PostGemContext {
  /** The gems near the page's posts, and where its places are registered: neither is ever served. */ atPlaces: GemPlaceContext;
  /** post id → canonical_place_id (fetched separately so the id is never served). */
  placeById: Map<string, string | null>;
  determined: boolean;
}

async function loadPostGemContext(
  db: SupabaseClient,
  rows: any[],
): Promise<PostGemContext> {
  const ids = rows.map((r) => r?.id).filter((v): v is string => typeof v === "string");
  const placeById = new Map<string, string | null>();
  try {
    if (ids.length > 0) {
      const { data, error } = await db
        .from("posts")
        .select("id, canonical_place_id")
        .in("id", ids);
      if (error) throw error;
      for (const r of (data as any[]) ?? []) placeById.set(r.id, r.canonical_place_id ?? null);
    }
    const atPlaces = await loadGemPlaceContext(db, rows.map((r) => (
      // the city's name is not used: its author writes that
      { placeId: placeById.get(r?.id) ?? null, lat: r?.public_lat ?? null, lng: r?.public_lng ?? null }
    )));
    return { atPlaces, placeById, determined: true };
  } catch {
    // Fail-closed: undetermined ⇒ every non-owner read coarsens.
    return { atPlaces: { gems: [] }, placeById, determined: false };
  }
}

/**
 * Coarsen a public post row's location when a protected/approximate Hidden Gem
 * constrains it. Owner sees their own post unchanged. When no gem constrains and
 * the batch was determined, the row passes through untouched (preserving the
 * user's intentional delayed-publish exact coordinate).
 */
function gemProtectPost(row: any, ctx: PostGemContext, viewerId: string): any {
  if (row?.author_id === viewerId) return row; // owner sees their own exact
  const lat = row?.public_lat ?? null;
  const lng = row?.public_lng ?? null;
  const placeId = ctx.placeById.get(row?.id) ?? null;
  const ceiling = ctx.determined
    ? gemCeilingAtPlace(ctx.atPlaces, { placeId, lat, lng })
    : UNDETERMINED_GEM_CEILING; // fail-closed
  if (ceiling == null) return row; // no gem constraint → unchanged
  const d = coarsenMediaLocation(
    {
      name: row?.location_name ?? null,
      city: row?.location_city ?? null,
      country: row?.location_country ?? null,
      lat,
      lng,
    },
    { locationVisibility: ceiling, isOwner: false, coarsenSeed: String(row?.id ?? ""), emitCoarseCoords: true },
  );
  return {
    ...row,
    location_name: d.name,
    location_city: d.city,
    location_country: d.country,
    public_location_label: d.name ?? d.city ?? d.country ?? null,
    public_lat: d.lat, // coarse grid-snapped — never the exact published coord
    public_lng: d.lng,
  };
}

/**
 * Redact sensitive location fields from responses served to non-author
 * audiences.  The raw location_name (exact venue) must be suppressed
 * whenever a privacy mode is active — callers should use
 * public_location_label instead.
 *
 * Exceptions:
 *   - mode is null or 'none' → no privacy is set; expose as-is.
 *   - mode is delayed_until_exit/time AND post_status='published' → the
 *     geofence was cleared; location intentionally revealed.
 */

/* ===========================================================================
 * POST /posts  — create a standalone or trip-attached post
 * ===========================================================================
 * - requires a valid bearer token (author = verified user; client author_id ignored)
 * - if trip_id present: trip must exist AND user must be owner/accepted member
 * - visibility=trip_only requires trip_id (schema + DB both enforce)
 * - service-role insert; audit fields set server-side
 */

/**
 * Awards social post-count stamps (first_post, storyteller, photographer) for a
 * newly-published post.  Exported so the trigger path can be tested in isolation
 * without spinning up the full HTTP server.
 *
 * Returns the list of slug names actually awarded (empty if none qualified or the
 * stamp system is disabled).  The caller is responsible for dispatching the
 * "passport.stamp_earned" push notification.
 */
export async function awardSocialPostStamps(
  sc: SupabaseClient,
  userId: string,
  postId: string,
  hasPhoto: boolean,
): Promise<string[]> {
  const [totalRes, photoRes] = await Promise.all([
    sc.from("posts").select("id", { count: "exact", head: true })
      .eq("author_id", userId).eq("status", "active").eq("post_status", "published"),
    sc.from("posts").select("id", { count: "exact", head: true })
      .eq("author_id", userId).eq("status", "active").eq("post_status", "published")
      .gt("media_count", 0), // 2026-10-24: uploads live in post_media, so media_urls no longer says "has a photo"; media_count does (create path, /complete, 3924)
  ]);

  const totalPosts = totalRes.count ?? 0;
  const photoPosts = photoRes.count ?? 0;

  const socialAwards: Array<{ slug: string }> = [];
  if (totalPosts >= 1)  socialAwards.push({ slug: "first_post" });
  if (totalPosts >= 10) socialAwards.push({ slug: "storyteller" });
  if (hasPhoto && photoPosts >= 25) socialAwards.push({ slug: "photographer" });

  const settled = await Promise.allSettled(
    socialAwards.map(({ slug }) =>
      awardStamp(sc, {
        userId,
        definitionSlug: slug,
        sourceType:     "posts",
        sourceId:       postId,
      }).then((r) => ({ slug, ...r })),
    ),
  );

  return settled
    .filter((r) => r.status === "fulfilled" && (r as any).value.awarded)
    .map((r) => (r as any).value.slug as string);
}

router.post("/posts", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  // Emergency kill switch: disable_posting — fail-CLOSED on DB error
  const flagSc = getServiceClient();
  // An ABSENT service client is the same unknown as an unreadable
  // feature_flags, and until this line it was not treated as one: the stop
  // was skipped and the write went through with a 2xx. degraded_unavailable
  // rather than feature_disabled, because nobody engaged a stop.
  if (killSwitchStateUnknown(flagSc)) {
    sendError(res, 'degraded_unavailable', KILL_SWITCH_UNKNOWN_MESSAGE);
    return;
  }
  if (await isKillSwitchEngaged(flagSc!, 'disable_posting')) {
    sendError(res, 'feature_disabled', 'Posting is temporarily disabled');
    return;
  }

  const parsed = createPostSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const { content, mediaUrls, tripId, visibility, composerUploadOperationId, composerPublicationOperationId } = parsed.data;
  const answerReplay = async (row: any): Promise<void> => {
    const original = await withPostMediaOne(flagSc, row);
    const refs = parsed.data.entityMentions ?? [];
    // A retry that omits a saved entity span must not notify the matching @handle.
    const links = row.content !== content ? 'other' : !refs.length && !content.includes('@') ? 'same' : await savedMentionReceipt(client, row, refs).catch(() => 'unreadable' as const), sameLinks = links === 'same';
    if (!sameLinks && refs.length && row.content === content && !(await noteUnsavedNames(client, row, refs)) && !isOut(row)) { sendError(res, 'degraded_unavailable', LINKS_UNFINISHED_MESSAGE); return; } // the first request stopped before its links were saved
    if (sameLinks || links === 'none') await tellMentioned(flagSc!, row, { authorId: user.id, content, refs, city: parsed.data.locationCity, country: parsed.data.locationCountry }, req.log);
    res.status(201).json({ ...original, ...(refs.length ? { entityMentionsSaved: sameLinks } : {}), exactPlaceHidden: await exactPlaceHiddenOf(flagSc!, row.id) }); };
  if (composerPublicationOperationId) {
    const previous = await flagSc!.from('posts').select(POST_COLUMNS).eq('author_id', user.id).eq('composer_publication_operation_id', composerPublicationOperationId).maybeSingle();
    if (previous.error) { sendError(res, 'db_error', 'Could not verify this publication.'); return; }
    if (previous.data) { await answerReplay(previous.data); return; }
  }
  if (composerUploadOperationId) {
    const previous = await flagSc!.from('posts').select(POST_COLUMNS).eq('author_id', user.id).eq('composer_upload_operation_id', composerUploadOperationId).maybeSingle();
    if (previous.error) { sendError(res, 'db_error', 'Could not verify this publication.'); return; }
    if (previous.data) { await answerReplay(previous.data); return; }
    const intent = await flagSc!.from('composer_upload_intents').select('storage_paths,state').eq('id', composerUploadOperationId).eq('owner_id', user.id).maybeSingle();
    const row = intent.data as unknown as { storage_paths?: string[]; state?: string } | null;
    if (intent.error || !['ready','published'].includes(row?.state ?? '') || !mediaUrls?.length || mediaUrls.some(url => !row?.storage_paths?.some(path => url === `post-media/${path}`))) { sendError(res, 'conflict', 'Draft upload is not ready.'); return; }
  }
  const {
    mediaType, addToPassport, locationName, locationPlaceId, locationCity,
    locationCountry, locationLat, locationLng, userGpsLat, userGpsLng,
    locationSource: locationSrc,
    locationVisibility,
    filterId, filterIntensity, mediaThumbnailUrl, mediaDurationSeconds,
    locationPrivacyMode: reqPrivacyMode, publishAfterTime, geofenceRadiusMeters,
    venueName, venueId, category, perspectiveVantage,
  } = parsed.data;
  const locationSource = locationSrc ?? 'none'; if (!(await neighborhoodOnlyModePermitted(flagSc, reqPrivacyMode))) { sendError(res, "feature_disabled", NEIGHBORHOOD_ONLY_DISABLED_MESSAGE); return; } const mediaHold = await postMediaModerationHold(flagSc, mediaUrls ?? []); if (mediaHold.state !== "clear") { sendError(res, mediaHold.state === "held" ? "conflict" : "degraded_unavailable", mediaHold.state === "held" ? POST_MEDIA_HELD_MESSAGE : POST_MEDIA_UNREADABLE_MESSAGE); return; } // §34 "Show neighborhood only" is refused, and nothing written, until media_neighborhood_only_mode_enabled (census-media §36); census-media MD269 (a), lead ruling D-82: while the moderation stage holds any of its media, the post is refused and nothing is written

  const uploadPlan = planPostMediaUploads(mediaUrls ?? [], user.id, mediaType ?? null); if (!uploadPlan.ok) { sendError(res, uploadPlan.code, uploadPlan.message); return; } const moderatedKeys = await moderatedUploadKeys(flagSc, uploadPlan.uploads); if (moderatedKeys === null) { sendError(res, "degraded_unavailable", POST_MEDIA_UNREADABLE_MESSAGE); return; } if (uploadPlan.uploads.some((u) => moderatedKeys.has(u.path))) { sendError(res, "conflict", POST_MEDIA_HELD_MESSAGE); return; } // ── Delayed geotag: compute sensitivity / privacy mode / geofence radius ── (and, before it, 2026-10-24 video playback part B: uploads become post_media rows per 2083/2098; a key that is not the author's or carries a moderation verdict is refused before anything is written)
  const sens = sensitivityLevel(venueName ?? null); const vantageDecision = await decidePerspectiveVantageWrite(flagSc, perspectiveVantage ?? null, category ?? null); if (!vantageDecision.ok) { sendError(res, vantageDecision.code, vantageDecision.message); return; } // §12 vantage: refused while media_perspective_vantage_enabled is off, and outside the category's §12 groups (census-media §36)
  const { mode: askedMode, waits, at: watchedAt } = await newPostMode(flagSc!, user.id, parsed.data), place = await placeOfNewPost(flagSc!, user.id, { mode: askedMode, placed: carriesPlace(parsed.data), waits, asked: locationVisibility, points: [{ lat: locationLat, lng: locationLng }, { lat: userGpsLat, lng: userGpsLng }, watchedAt] }); if (!place) { sendError(res, "degraded_unavailable", PLACE_SETTINGS_UNREAD); return; } const privacyMode = place.mode; // also "Use delayed posting by default", lib/delayedPosting, and "Pulse posts" on the location settings page, lib/newPostPlace
  const radius = leftAfterMeters(parsed.data.locationKind, sens, geofenceRadiusMeters) + roundedPointSlackMeters(locationLat ?? watchedAt?.lat, locationLng ?? watchedAt?.lng); // a point GET /places/reverse rounded: without the slack the fence can already leave its author outside, and "after I leave" would publish while they are there
  const publicLabel = safeLocationLabel(locationName ?? null, locationCity ?? null, locationCountry ?? null, privacyMode, sens);

  // Determine delayed-publish status from chosen privacy mode
  let delayedStatus: string = 'published';
  let publishAfterExitFlag = false;
  let publishEligibleAt: string | null = null;
  if (waits) {
    const wait = waitingColumns(watchedAt, radius); delayedStatus = wait.post_status;
    publishAfterExitFlag = wait.publish_after_exit; publishEligibleAt = wait.publish_eligible_at;
  } else if (askedMode === 'delayed_until_time' && publishAfterTime) {
    delayedStatus = 'pending_delay';
    publishEligibleAt = publishAfterTime;
  }
  const tellsOthers = delayedStatus === 'published' && visibility !== 'private'; // others see the stamps that a post earns, and when. One that waits or is private earns them when it is out for somebody (lib/postReleaseEffects)
  // Trip-attached: verify existence + accepted membership BEFORE writing.
  if (tripId) {
    if (!(await tripExists(client, tripId))) {
      sendError(res, "not_found", "Trip not found");
      return;
    }
    if (!(await isAcceptedTripMember(client, tripId, user.id))) {
      // invited-but-not-accepted, declined, removed, or non-member all land here
      sendError(res, "not_member", "You must be an accepted member of this trip to post to it");
      return;
    } if (await refuseRetainedTripWrite(res, flagSc, tripId, user.id)) return; // given back the record of an ended trip only: read, not write
  }

  // SERVER-OWNED location verification. Client verification flags are never
  // trusted (they aren't accepted by the schema). We compute the result here.
  const linked = await checkPostMentions(client, req, user.id, parsed.data);
  if (linked !== 'ok') {
    if (linked === 'invalid') sendError(res, 'conflict', 'A selected event or place changed. Select it again or remove the mention.');
    else if (linked === 'disabled') sendError(res, 'feature_disabled', 'Tagging is currently disabled.');
    else sendError(res, 'degraded_unavailable', 'Could not check these mentions. Try again.');
    return;
  }
  const verdict = verifyLocation({
    locationLat: locationLat ?? null,
    locationLng: locationLng ?? null,
    userGpsLat: userGpsLat ?? null,
    userGpsLng: userGpsLng ?? null,
    locationSource: locationSource ?? 'none',
  });

  const postRow = {
      author_id: user.id, // verified user only — never from client
      trip_id: tripId ?? null,
      composer_upload_operation_id: composerUploadOperationId ?? null,
      composer_publication_operation_id: composerPublicationOperationId ?? null,
      content: content ?? "",
      media_urls: uploadPlan.external, media_count: uploadPlan.uploads.length, has_video: uploadPlan.uploads.some((u) => u.kind === "video"), primary_media_type: uploadSummary(uploadPlan.uploads)?.primary_media_type ?? null, // 2026-10-24: external references only (2083); uploads are rows, written below. Explicit keys (no spread) so check:write-path-columns resolves the payload; 0/false/null are the columns' own defaults
      media_type: mediaType ?? null,
      visibility,
      status: "active",
      // tagged location
      location_name: locationName ?? null,
      location_place_id: locationPlaceId ?? null,
      location_city: locationCity ?? null,
      location_country: locationCountry ?? null,
      location_lat: locationLat ?? watchedAt?.lat ?? null, // of a place that is only mentioned: for the author's phone, which watches it
      location_lng: locationLng ?? watchedAt?.lng ?? null,
      // private GPS (internal only; never in public projections)
      user_gps_lat: userGpsLat ?? null,
      user_gps_lng: userGpsLng ?? null,
      location_source: locationSource,
      // server-decided verification
      location_verified: verdict.locationVerified,
      location_verified_at: verdict.locationVerified ? new Date().toISOString() : null,
      location_distance_meters: verdict.distanceMeters,
      add_to_passport: addToPassport ?? true,
      created_by: user.id,
      updated_by: user.id,
      source: parsed.data.entityMentions?.length ? LINKED_POST_SOURCE : "api_server", // the links are stored after the post: if the server stops in between, the row still says that there were some
      // editorial category
      category: category ?? null, perspective_vantage: vantageDecision.write, // undefined unless a vantage was chosen with the flag on — supabase-js drops an undefined key, so every other insert is byte-identical (census-media §36)
      // media filters
      filter_id: filterId ?? 'original',
      filter_intensity: filterIntensity ?? 100,
      media_thumbnail_url: mediaThumbnailUrl ?? null,
      media_duration_seconds: mediaDurationSeconds ?? null,
      // ── delayed geotag fields ──────────────────────────────────────────────
      location_privacy_mode: privacyMode,
      geotag_verified: verdict.locationVerified,
      geotag_credit_awarded: false, // set to true below after anti-abuse check
      original_lat: locationLat ?? null,   // private — never in public SELECTs
      original_lng: locationLng ?? null,   // private — never in public SELECTs
      venue_id: venueId ?? null,
      venue_name: venueName ?? null,
      public_location_label: publicLabel,
      geofence_radius_meters: radius,
      publish_after_exit: publishAfterExitFlag,
      publish_after_time: publishAfterTime ?? null,
      publish_eligible_at: publishEligibleAt,
      location_sensitivity_level: sens,
      post_status: delayedStatus,
    };
  let result: { data: any; error: { message: string } | null };
  let replayed = false;
  if (composerUploadOperationId) {
    const postId = randomUUID();
    const rows = await buildUploadRows(flagSc!, postId, user.id, uploadPlan.uploads, { durationSeconds: mediaDurationSeconds ?? null });
    const committed = await commitComposerPost(flagSc!, user.id, { ...postRow, id: postId }, rows);
    replayed = committed.ok && committed.repeated;
    result = committed.ok ? await client.from('posts').select(POST_COLUMNS).eq('id', committed.id).eq('author_id', user.id).single() : { data: null, error: committed.error };
  } else {
    result = await client.from('posts').insert(postRow).select(POST_COLUMNS).single();
  }
  const { data, error } = result;

  if (error) {
    const first = composerPublicationOperationId && (error as { code?: string }).code === '23505' ? await flagSc!.from('posts').select(POST_COLUMNS).eq('author_id', user.id).eq('composer_publication_operation_id', composerPublicationOperationId).maybeSingle() : null;
    if (first?.data) await answerReplay(first.data); else { req.log.error({ err: error }, "Failed to insert post"); sendError(res, "db_error", error.message); } // sent twice at the same moment: the other one is the post
    return;
  }
  if (replayed) { await answerReplay(data); return; }
  if (!composerUploadOperationId) { const rowsWrite = await insertUploadRows(flagSc, String((data as any).id), user.id, uploadPlan.uploads, { durationSeconds: mediaDurationSeconds ?? null }); if (!rowsWrite.ok) { req.log.error({ err: rowsWrite.error, postId: (data as any).id }, "post create: post_media write failed; removing the post"); const { error: undoErr } = await flagSc!.from("posts").delete().eq("id", (data as any).id); if (undoErr) req.log.error({ err: undoErr, postId: (data as any).id, flag: "post_without_uploaded_media" }, "post create: compensation failed; a post exists without its uploaded media"); sendError(res, "db_error", "We couldn't attach your photos and videos. Please try again."); return; } } { const msc = getServiceClient(); if (msc) void recordPostMediaAttachments(msc, { postId: String((data as any).id), authorId: user.id, mediaUrls: mediaUrls ?? [] }); } // §6.1 post→asset link, gated inside (census-media §20)
  if (composerUploadOperationId) void import('./composerUploads.js').then(({ activatePublishedComposerMedia }) => activatePublishedComposerMedia(flagSc!, user.id, composerUploadOperationId));
  // Compass activity ingestion — fire-and-forget
  recordActivityEvent(
    getServiceClient(),
    user.id,
    "post_published",
    { city: locationCity ?? undefined },
  );

  // Language detection — fire-and-forget; sets posts.original_language for translation.
  if ((content ?? '').trim()) {
    const _sc = getServiceClient();
    if (_sc) {
      detectAndStoreLanguage(_sc, 'post', (data as any).id, content ?? '', req.log).catch(() => {});
    }
  }

  // Auto-create a passport postcard when eligible (media + add_to_passport +
  // active). Best-effort: a postcard failure must NOT corrupt the post. The
  // unique(post_id) constraint prevents duplicates.
  let postcard: any = null;
  if (shouldCreatePostcard({ mediaUrls: mediaUrls ?? [], addToPassport: addToPassport ?? true, status: 'active' })) {
    const pc = await client
      .from("passport_postcards")
      .insert({
        post_id: (data as any).id,
        user_id: user.id,
        media_url: (mediaUrls as string[])[0],
        caption: content ?? null,
        location_name: locationName ?? null,
        location_city: locationCity ?? null,
        location_country: locationCountry ?? null,
        location_verified: verdict.locationVerified,
        stamp_eligible: verdict.stampEligible,
        stamp_reason: verdict.stampReason,
        verification_method: verdict.verificationMethod,
        verified_distance_meters: verdict.distanceMeters,
        verified_at: verdict.locationVerified ? new Date().toISOString() : null,
        visibility,
        status: 'active',
      })
      .select("id, post_id, location_verified, stamp_eligible, stamp_reason, verification_method")
      .single();
    if (pc.error) {
      // Log but don't fail the post (rollback plan: posting must survive).
      req.log.error({ err: pc.error }, "Postcard auto-create failed (post still created)");
    } else {
      postcard = pc.data;

      // GPS-verified city stamp: earned only when stamp_eligible=true AND a city name is present. Others see it on the passport,
      // and it names the town to everybody, so only a post that everybody may see earns it, and one that hides its town never does.
      if (verdict.stampEligible && locationCity && tellsOthers) {
        const sc = getServiceClient();
        if (sc && !(await hidesItsTown(sc, data)) && visibility === 'public') await awardVerifiedCity(sc, { userId: user.id, postId: (data as any).id, postcardId: postcard.id, city: locationCity, country: locationCountry ?? null }, req.log);
      }

      // Fire-and-forget: award first_postcard stamp on a user's first passport postcard.
      if (tellsOthers) void (async () => {
        try {
          const sc = getServiceClient();
          if (!sc) return;
          // first_postcard is not a presence stamp (2970) and is awarded whether
          // or not the location was verified, so it carries no place
          // (census-highlights-memories H4). The GPS-gated awards above keep theirs.
          const result = await awardStamp(sc, placelessAward({
            userId:        user.id,
            definitionSlug: "first_postcard",
            // "postcards" skips validateSource() table lookup — postcard IDs live
            // in passport_postcards, not in the posts table.
            sourceType:    "postcards",
            sourceId:      (data as any).id,
          }));
          if (result.awarded) {
            const notifSvc    = new NotificationService(sc);
            const notifRouter = new NotificationRouter(sc);
            const row = await notifSvc.create({
              userId:     user.id,
              eventType:  "passport.stamp_earned",
              sourceType: "postcards",
              sourceId:   (data as any).id,
              params:     { location: FIRST_POSTCARD_STAMP_LOCATION_TEXT },
            });
            if (row) await notifRouter.route(row);
          }
        } catch {}
      })();
    }
  }

  // Pulse GPS tag — write fire-and-forget after the post is committed.
  // Enforces privacy rules: the word that was chosen; hotel blur → neighborhood cap.
  // Never blocks the response; a failure must not corrupt the post.
  {
    const sc = getServiceClient();
    if (sc) {
      writePulseGeoTag(sc, {
        postId:                    (data as any).id,
        userId:                    user.id,
        userGpsLat:                userGpsLat   ?? null,
        userGpsLng:                userGpsLng   ?? null,
        locationCity:              locationCity ?? null,
        locationCountry:           locationCountry ?? null,
        venueName:                 locationName ?? null,
        locationVisibilityOverride: (locationVisibility ?? null) as any, settings: place.settings, nearStay: place.nearStay,
      }).catch((err) => {
        req.log.warn({ err }, "pulse_geo_tag write failed (non-fatal)");
      });
    }
  }

  const refs = parsed.data.entityMentions;
  let entityMentionsSaved: boolean | undefined;
  if (refs?.length) {
    entityMentionsSaved = await savePostMentions(client, (data as any).id, refs).catch(() => false);
    if (!entityMentionsSaved) { req.log.warn('Post saved without selected links'); if (!(await noteUnsavedNames(client, data as any, refs)) && !isOut(data as any)) { await undoUnlinkedPost(client, data as any, !!composerUploadOperationId, req, res); return; } }
  }

  // Mentions, hashtags and the notices of them. A post that waits cannot be opened yet, so nobody is told before it
  // is published (lib/postReleaseEffects). Non-fatal: a tagging failure must never block the post write path.
  if (delayedStatus === 'published') {
    const sc = getServiceClient();
    if (sc) await tellMentioned(sc, data as any, { authorId: user.id, content, refs, city: locationCity, country: locationCountry }, req.log);
  }

  // ── Geotag credit + anti-abuse (fire-and-forget, non-fatal) ────────────────
  // Credit is awarded at creation time (not publish time) when location is GPS-verified.
  // Anti-abuse: max 3 credits per user per venue per 24 h window.
  if (verdict.locationVerified && venueName) {
    const sc = getServiceClient();
    if (sc) {
      const capVerdict = await isGeotagCreditRateLimited(sc, user.id, venueName)
        .catch((): GeotagCreditVerdict => "unknown");
      const postId = (data as any).id as string;
      if (capVerdict === "over_cap") {
        // Flag for safety review instead of awarding credit
        { const { error: refused } = await sc.from("posts").update({ post_status: "pending_safety_review" }).eq("id", postId); if (refused) req.log?.error({ err: refused }, "post could not be held for the safety review"); }
        await logDelayedEvent(sc, postId, user.id, "credit_rate_limited", {
          metadata: { venue_name: venueName, reason: "rate_limit_exceeded" },
        });
      } else if (capVerdict === "under_cap") {
        await sc.from("posts").update({ geotag_credit_awarded: true }).eq("id", postId);
        await logDelayedEvent(sc, postId, user.id, "geotag_credit_awarded", {
          metadata: { venue_name: venueName, sensitivity: sens },
        });
      } else {
        // "unknown": the cap could not be counted. Award nothing, accuse nobody,
        // leave the post exactly as it is. See isGeotagCreditRateLimited.
        req.log.warn(
          { postId },
          "geotag credit cap unreadable — credit withheld, post left unflagged",
        );
      }
    }
  }

  // Log created_pending event for all delayed posts
  if (delayedStatus !== 'published') {
    const sc = getServiceClient();
    if (sc) {
      await logDelayedEvent(sc, (data as any).id, user.id, "created_pending", {
        lat: locationLat ?? undefined,
        lng: locationLng ?? undefined,
        metadata: { privacy_mode: privacyMode, post_status: delayedStatus },
      });
    }
  }

  res.status(201).json({ ...(await withPostMediaOne(getServiceClient() ?? client, data)), postcard, entityMentionsSaved, exactPlaceHidden: place.exactPlaceHidden }); // 2026-10-24: the created post carries its media (#3585's shape-B rule, now that uploads are rows)

  // Fire-and-forget: resolve the post's tagged location to a canonical venue-level
  // place record. Fail-soft — a resolution failure must never affect the post.
  if (locationName && locationLat != null && locationLng != null) {
    const placeSc = getServiceClient();
    if (placeSc) {
      // `places` is served to everybody. Whether this post may ADD its place there is
      // decided in lib/places/postPlace.ts, from the post as it is stored when the
      // row is written: only a published post that everybody may see, and that shows
      // its place for good, adds one. A private, trip-only, held-back, hidden or
      // moderated post can only be matched to a place that exists already. A post
      // that is published, or made public, later adds its place then: that is
      // syncPostPlace, called wherever a post's audience or status changes.
      void resolvePostPlace(placeSc, (data as any).id).then(async (result) => {
        const callbackNow = new Date();
        if (result?.placeId) {
          await placeSc
            .from("posts")
            .update({ canonical_place_id: result.placeId })
            .eq("id", (data as any).id)
            .is("canonical_place_id", null); // guard against race
          // A day only materializes from activity that is already eligible for
          // the public place surface. Private, delayed, hidden, or moderated
          // source content must not reveal an activity anchor.
          if (result.listed && isEligiblePlaceDayPost(result.post)) {
            void ensurePlaceDay(placeSc, result.placeId, new Date((data as any).created_at ?? callbackNow));
          }

          // Bucket classification — fail-soft, never blocks post creation.
          try {
            const postId = (data as any).id as string;
            const buckets = classifyBuckets({
              tags: Array.isArray((data as any).tags) ? (data as any).tags : [],
              caption: content ?? null,
              category: category ?? null,
            });
            const postedAt = (data as any).created_at ?? callbackNow.toISOString();

            // Attempt to increment bucket counts in place_coverage_buckets.
            const upsertOk = buckets.length === 0
              ? true // nothing to upsert
              : await incrementBucketCounts(placeSc, postId, result.placeId, buckets, postedAt);

            if (!upsertOk) {
              postsLogger.warn({ postId, placeId: result.placeId }, "bucket upsert failed (non-fatal)");
            }

            // Store classified buckets on the post row and mark as done.
            // bucket_classified is set true only when there are no matches (genuinely empty)
            // OR when the count upsert succeeded — so a transient DB failure leaves the
            // post available for retry by the Phase-2 backfill worker.
            await placeSc
              .from("posts")
              .update({
                post_buckets:       buckets,
                bucket_classified:  buckets.length === 0 || upsertOk,
              })
              .eq("id", postId);
          } catch (bucketErr) {
            postsLogger.warn({ err: bucketErr, postId: (data as any).id }, "bucket classification failed (non-fatal)");
          }
        }
      }).catch((err) => {
        postsLogger.warn({ err, postId: (data as any).id }, "canonical place resolve failed (non-fatal)");
      });
    }
  }

  // Feed Pulse post creation into Trust Engine (fire-and-forget; flag-gated internally)
  void recordTrustEvent(client, {
    userId: user.id,
    eventType: "pulse_post_created",
    category: "content_quality",
    delta: 1,
    severity: "minor",
    sourceType: "pulse_post",
    sourceId: (data as any).id,
    dedupWindowHours: 2,
  });

  // Fire-and-forget: social post-count stamps.
  // first_post → 1st published post; storyteller → 10 posts; photographer → 25 posts with photos.
  // Trigger logic lives in awardSocialPostStamps() so it can be unit-tested independently. The same three for a post that comes out later: lib/postReleaseEffects.
  if (tellsOthers) void (async () => {
    try {
      const stampSc = getServiceClient();
      if (!stampSc) return;
      const postId   = (data as any).id as string;
      const hasPhoto = (mediaUrls ?? []).length > 0; // the request's media: uploads no longer sit in media_urls (2026-10-24)

      const awardedSlugs = await awardSocialPostStamps(stampSc, user.id, postId, hasPhoto);

      if (awardedSlugs.length > 0) {
        const notifSvc    = new NotificationService(stampSc);
        const notifRouter = new NotificationRouter(stampSc);
        const row = await notifSvc.create({
          userId:     user.id,
          eventType:  "passport.stamp_earned",
          sourceType: "posts",
          sourceId:   postId,
          params: { stamps: awardedSlugs.join(","), count: String(awardedSlugs.length) },
        });
        if (row) await notifRouter.route(row);
      }
    } catch {}
  })();
});

// ── Delayed geotag helpers ────────────────────────────────────────────────────

/** Append an event to the delayed_post_location_events table. Non-fatal. */
async function logDelayedEvent(
  db: any,
  postId: string,
  userId: string,
  eventType: string,
  extra?: { lat?: number; lng?: number; metadata?: Record<string, unknown> },
): Promise<void> {
  const { error } = await db.from("delayed_post_location_events").insert({
    post_id: postId,
    user_id: userId,
    event_type: eventType,
    lat: extra?.lat ?? null,
    lng: extra?.lng ?? null,
    metadata: extra?.metadata ?? null,
  });
  if (error) {
    postsLogger.warn({ err: error, postId, eventType }, "delayed post event write failed (non-fatal)");
  }
}

/**
 * Anti-abuse: has the user already received 3 geotag credits at this venue in
 * the last 24 hours?
 *
 * ── WHY THREE ANSWERS AND NOT TWO ───────────────────────────────────────────
 * This used to return a boolean, and supabase-js RESOLVES on a DB error, so
 * `const { count } = await …` gave `count: undefined` → `?? 0` → ZERO for both
 * "no credits at this venue yet" and "delayed_post_location_events could not be
 * read". Zero never reaches the cap, so an unreadable table awarded the geotag
 * credit every single time — the cap simply stopped existing for the length of
 * the outage, which is the window an abuser is farming in.
 *
 * But `true` is not the honest fix either: the caller's rate-limited branch
 * moves the post to `pending_safety_review` and writes a `credit_rate_limited`
 * event. That is a MODERATION ASSERTION about the user, and a read failure is
 * no evidence that they did anything. Flipping the boolean would trade "fabricate
 * a reward" for "fabricate an accusation".
 *
 * So the answer is a third state. `"unknown"` awards nothing and accuses nobody:
 * the post keeps its normal status, no credit is granted, and the operator sees
 * a warn line. The credit is the thing the cap protects, and a credit that was
 * never awarded can be awarded later; a post wrongly parked in safety review,
 * and a credit wrongly granted past the cap, both persist.
 */
type GeotagCreditVerdict = "under_cap" | "over_cap" | "unknown";

async function isGeotagCreditRateLimited(
  db: any,
  userId: string,
  venueName: string | null,
): Promise<GeotagCreditVerdict> {
  if (!venueName) return "under_cap";
  const since = new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString();
  try {
    const { count, error } = await db
      .from("delayed_post_location_events")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("event_type", "geotag_credit_awarded")
      .gte("created_at", since)
      .filter("metadata->>venue_name", "eq", venueName);
    if (error) return "unknown";
    return (count ?? 0) >= 3 ? "over_cap" : "under_cap";
  } catch {
    return "unknown";
  }
}

/* ===========================================================================
 * GET /posts  — global feed OR following feed
 * ===========================================================================
 * feed=global (default): active PUBLIC STANDALONE posts for all users.
 * feed=following: public standalone posts from users the caller follows only.
 *
 * Hard privacy rules enforced at the query level for BOTH modes:
 *   - visibility = "public" only (never trip_only or private)
 *   - trip_id IS NULL (standalone only — no trip content leaks)
 *   - status = "active" (no deleted/hidden/reported posts)
 *   - never returns user_gps_lat/lng (not in any SELECT column list)
 * Auth required for both modes.
 */
router.get("/posts", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const parsed = listPostsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }
  const { limit, before, feed } = parsed.data;

  // ── Following feed ────────────────────────────────────────────────────────
  if (feed === "following") {
    const sc = getServiceClient();
    if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

    // Step 1: who does this user follow?
    // census-media §47: the WHOLE follow graph, read by key — one unbounded read
    // was cut at PostgREST's 1,000 rows, and the creators past it never appeared.
    const followRead = await readWholeColumn(sc, "user_follows", "following_id", (q: any) => q.eq("follower_id", user.id));
    const followErr = followRead.ok ? null : followRead.error;
    if (followErr) {
      req.log.error({ err: followErr }, "Failed to load following list for feed");
      sendError(res, "db_error", followErr.message);
      return;
    }
    const rawFollowingIds: string[] = followRead.ok ? followRead.value : [];
    if (rawFollowingIds.length === 0) {
      res.status(200).json({ posts: [], feed: "following" });
      return;
    }

    // Defensive layer: strip private accounts whose follow was never accepted.
    // user_follows rows for private accounts are only written on acceptance, but
    // if an account turned private AFTER being followed the row can be stale.
    // Cross-check: private followees must also have a user_friendships row.
    let followingIds = rawFollowingIds;
    try {
      const { data: privateFollowees, error: privateErr } = await readByIds(rawFollowingIds, (part) => sc
        .from("profiles")
        .select("id")
        .in("id", part)
        .or("is_private.eq.true,passport_visibility.eq.private"));
      // "None of these followees are private" and "the privacy query was
      // rejected" both arrive as an empty/null list, and only the first one
      // means the defensive layer had nothing to do. A schema/query error here
      // degrades the feed to unfiltered — which is the exact case this layer
      // exists to cover — so it must not pass silently.
      if (privateErr) {
        req.log.warn(
          { code: (privateErr as any)?.code, err: privateErr, userId: user.id },
          "following feed: private-followee lookup failed — stale-follow privacy cross-check skipped",
        );
      }
      if (privateFollowees && privateFollowees.length > 0) {
        const privateIdSet = new Set<string>(privateFollowees.map((p: any) => p.id));
        const { data: friendships, error: friendshipErr } = await sc
          .from("user_friendships")
          .select("user_a, user_b")
          .or(`user_a.eq.${user.id},user_b.eq.${user.id}`);
        // Fails the other way: an unreadable friendships table looks like "no
        // accepted friendships", so every private followee is dropped. Safe,
        // but a silently emptied following feed is not something to guess at.
        if (friendshipErr) {
          req.log.warn(
            { code: (friendshipErr as any)?.code, err: friendshipErr, userId: user.id },
            "following feed: user_friendships read failed — private followees will all be excluded",
          );
        }
        const acceptedPrivate = new Set<string>();
        for (const f of friendships ?? []) {
          const other = (f as any).user_a === user.id ? (f as any).user_b : (f as any).user_a;
          if (privateIdSet.has(other)) acceptedPrivate.add(other);
        }
        followingIds = rawFollowingIds.filter(id => !privateIdSet.has(id) || acceptedPrivate.has(id));
        if (followingIds.length === 0) {
          res.status(200).json({ posts: [], feed: "following" });
          return;
        }
      }
    } catch (err) {
      req.log.warn(
        { err, userId: user.id },
        "following feed: stale-follow privacy cross-check rejected — degrading to unfiltered",
      );
    }

    // Step 1b: fetch caller's hidden post IDs before the main LIMIT query so the DB returns exactly `limit` visible posts (no premature end-of-feed).
    const apart = await readBlockExclusions(sc, user.id); if (!apart.ok) { sendError(res, "degraded_unavailable", FEED_UNFILTERED); return; } followingIds = followingIds.filter((id) => !apart.ids.has(id)); if (followingIds.length === 0) { res.status(200).json({ posts: [], feed: "following" }); return; } // whatever a stale follow says, a block closes both ways
    const followingHiddenIds: string[] = []; const followingFailed = new FailedSources(req.log, "following feed"); // census-media §47: every read this feed could not make is named in failedSources
    const followingHiddenRead = await readWhole<any>((after, size) => afterKey(
      sc
        .from("post_hides")
        .select("post_id", { count: "exact" })
        .eq("user_id", user.id).order("post_id", { ascending: true }).limit(size), "post_id", after), (r) => String(r.post_id));
    if (followingHiddenRead.ok) for (const r of followingHiddenRead.value) followingHiddenIds.push(r.post_id); else followingFailed.note("post_hides", followingHiddenRead.error);
    // ^ census-media §47: the WHOLE hide list, by key; an unread one is NAMED (the page is still served) — never "nothing hidden".

    // Step 2: public standalone active published posts from followed users only.
    const hidden = leaveOut(followingHiddenIds, followingIds.length), matching = (authors: string[]) => { let q = sc
      .from("posts")
      .select(POST_COLUMNS)
      .in("author_id", authors)
      .is("trip_id", null)
      .eq("visibility", "public")
      .eq("status", "active")
      .eq("post_status", "published");
      // Not everybody followed fits into one address: each part of them brings its own
      // newest posts, and the page is the newest of all of these (lib/idParts.ts).
    if (before) q = q.lt("created_at", before);
    if (hidden.first) q = q.not("id", "in", hidden.first); return q; };
    const browse = (from?: number, to?: number) => readFirstByIds<any>(followingIds, matching, newestFirst(limit, from, to)); // authors who may not be read now, and hidden posts the address has no room for, are dropped here, and older windows are read until the page is full
    const { data: postRows, error: postErr, cut }: ReadOn = await readUntilEnough<any>(browse, (rows) => readableNow(sc, user.id, rows.filter((post) => !hidden.rest.has(post.id))), { enough: limit, window: limit * 3, most: ROWS_PER_READ - limit * 3 }); if (!postRows && !postErr) { sendError(res, "degraded_unavailable", FEED_UNFILTERED); return; }
    if (postErr) {
      req.log.error({ err: postErr }, "Failed to load following feed posts");
      sendError(res, "db_error", postErr.message);
      return;
    }
    const posts: any[] = await withPlaceWords<any>(sc, (postRows ?? []).slice(0, limit), user.id); if (cut) followingFailed.note("posts", NOT_TO_THE_END);

    // Step 3: batch-fetch author profiles (one query for all unique authors).
    const authorIds = [...new Set(posts.map((p) => p.author_id))];
    let profileMap: Record<string, any> = {};
    if (authorIds.length > 0) {
      const { data: profiles, error: profilesErr } = await sc
        .from("profiles")
        .select("id, handle, name, username, full_name, avatar_url, is_official")
        .in("id", authorIds);
      const allowedNames = await nameVisibilitySet(sc, authorIds); if (profilesErr) followingFailed.note("profiles", profilesErr); // §47: an unread author is named, not shown as no author
      for (const p of profiles ?? []) profileMap[p.id] = sanitizeIdentity(p as any, allowedNames, user.id);
    }

    // Step 4: batch-fetch engagement counts + likedByMe + savedByMe + stampCount + isStampedByViewer.
    const postIds = posts.map((p) => p.id);
    // census-media §47 — the DV-83 verifiers' finding (census-discovery §118.13). This block read the cached
    // like/comment/save columns and the viewer's own rows in one Promise.all and looked at none of the errors:
    // supabase-js RESOLVES { data: null, error }, so an unreadable post_saves made every post read
    // savedByMe:false, an unreadable content_stamps made every count 0, and nothing said so. It also counted
    // stamps by reading one row per stamp — an unbounded read PostgREST cuts at 1,000 rows, so a busy page was
    // undercounted in silence. Now lib/postCounters.loadPostEngagement:
    //   - likeCount / stampCount: exact, from content_stamps read WHOLE, by key;
    //   - commentCount: exact and live (non-deleted posts_comments), not the cached comment_count;
    //   - saveCount: exact and live (post_saves), not the cached save_count, which
    //     POST /media/:id/save never maintained;
    //   - likedByMe / isStampedByViewer / savedByMe: the viewer's own rows;
    // and a read that fails leaves ITS fields null on every post and names its table in failedSources —
    // never 0, never false — while the reads that worked still answer.
    const engMap = await loadPostEngagement(sc, postIds, user.id, followingFailed);
    // Every post on the page has an entry; UNKNOWN_POST_ENGAGEMENT below is only a guard.
    // The global and trip feeds and GET /posts/:postId read the same way (one helper, one rule).

    // Step 5: enrich with positioned @mention + #hashtag spans.
    const followingSpansMap = posts.length > 0
      ? await enrichPostSpans(sc, req, posts, user.id)
      : {};

    // Step 5.5: batch-fetch structured media for posts that carry video/images.
    const followingMediaByPost: Record<string, any[]> = {};
    // census-media §47: an unread post_media is NAMED in failedSources and each post's `media` is null
    // (unknown) — not [] ("this post has no media"). A missing media list still never breaks the feed.
    let followingMediaUnread = false;
    if (postIds.length > 0) {
      try {
        const { data: mediaRows, error: mediaErr } = await sc
          .from("post_media")
          .select(POST_MEDIA_FEED_COLUMNS + (await stampOverlayCol(sc)) + (await feedVariantCol(sc)))
          .in("post_id", postIds)
          .eq("processing_status", "ready")
          .neq("moderation_status", "rejected");
        if (mediaErr) {
          followingMediaUnread = true;
          followingFailed.note("post_media", mediaErr);
        }
        for (const m of (mediaRows ?? []) as any[]) {
          if (!followingMediaByPost[m.post_id]) followingMediaByPost[m.post_id] = [];
          followingMediaByPost[m.post_id].push(m);
        }
      } catch (err) {
        // A THROWN client fault (a network reset); a resolved error is handled above.
        followingMediaUnread = true;
        followingFailed.note("post_media", err);
      }
    }

    // Step 6: merge author + engagement + spans + media into each post.
    // Hidden-Gem location protection (fail-closed) — coarsens public coords/labels
    // for posts that sit at / are tagged to a protected gem.
    const followingGemCtx = await loadPostGemContext(sc, posts); const followingFallback = await mediaUrlsFallback(sc, posts, followingMediaByPost, followingMediaUnread); // 2026-10-24: a post with no post_media row serves its media_urls uploads
    const merged = posts.map((p) => {
      const safe = withholdReleaseTiming(p.author_id === user.id ? p : gemProtectPost(mapPublicPost(p), followingGemCtx, user.id), user.id); // census-media MD79 (verifier F1): the author is never capped; F6: the release instant is the author's alone
      const pr = profileMap[p.author_id];
      const eng = engMap.get(p.id) ?? UNKNOWN_POST_ENGAGEMENT; // census-media §47: null is "could not be read", never 0/false
      const spans = (followingSpansMap as any)[p.id] ?? { tags: [], hashtagUsages: [] };
      return {
        ...safe,
        author: pr
          ? {
              id:         pr.id,
              handle:     pr.handle ?? pr.username ?? null,
              username:   pr.handle ?? pr.username ?? null,
              name:       pr.name ?? pr.full_name ?? null,
              avatarUrl:  pr.avatar_url ?? null,
              isOfficial: (pr.is_official as boolean) ?? false,
            }
          : null,
        likeCount: eng.likeCount,
        commentCount: eng.commentCount,
        likedByMe: eng.likedByMe,
        saveCount: eng.saveCount,
        savedByMe: eng.savedByMe,
        stampCount: eng.stampCount,
        isStampedByViewer: eng.isStampedByViewer,
        canLike: true,
        canComment: true,
        canShare: true,
        tags: spans.tags,
        hashtagUsages: spans.hashtagUsages,
        media: projectedMedia(p.id, followingFallback, followingMediaUnread ? null : postMediaForViewer(filterPostMedia(followingMediaByPost[p.id] ?? []), p, user.id)),
      };
    });

    res.status(200).json({ posts: merged, feed: "following", ...followingFailed.body() });
    return;
  }

  // ── Global feed (default) ─────────────────────────────────────────────────
  const svc = getServiceClient();
  if (!svc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Pre-fetch IDs to exclude before the LIMIT query so the DB returns exactly
  // `limit` visible posts without premature end-of-feed.
  const globalHiddenIds: string[] = []; const globalFailed = new FailedSources(req.log, "global feed"); // census-media §47: every read this feed could not make is named in failedSources
  const globalHiddenRead = await readWhole<any>((after, size) => afterKey(
    svc
      .from("post_hides")
      .select("post_id", { count: "exact" })
      .eq("user_id", user.id).order("post_id", { ascending: true }).limit(size), "post_id", after), (r) => String(r.post_id));
  if (globalHiddenRead.ok) for (const r of globalHiddenRead.value) globalHiddenIds.push(r.post_id); else globalFailed.note("post_hides", globalHiddenRead.error);
  // ^ census-media §47: the WHOLE hide list, by key; an unread one is NAMED (the page is still served) — never "nothing hidden".

  // Exclude posts from private-profile authors. The global feed is shown to all
  // authenticated users; private accounts' content must not surface to non-followers.
  // We check three sources so a user who set privacy via any route is covered:
  //   1. profiles.is_private = true  (synced from privacy PATCH)
  //   2. profiles.passport_visibility = 'private'  (separate passport toggle)
  //   3. profile_privacy_settings.profile_visibility = 'private'  (canonical settings row)
  const privateAuthorIdSet = new Set<string>();
  {
    let lookupFailure: unknown = null;
    try {
      const [profRead, settingsRead] = await Promise.all([ // census-media §47: both lists read WHOLE, by key — one unbounded read was cut at 1,000 rows, and the 1,001st private account's posts reached this feed
        readWhole<any>((after, size) => afterKey(svc.from("profiles").select("id", { count: "exact" }).or("is_private.eq.true,passport_visibility.eq.private").order("id", { ascending: true }).limit(size), "id", after), (r) => String(r.id)),
        readWhole<any>((after, size) => afterKey(svc.from("profile_privacy_settings").select("user_id", { count: "exact" }).eq("profile_visibility", "private").order("user_id", { ascending: true }).limit(size), "user_id", after), (r) => String(r.user_id)),
      ]); const profRes = asResult(profRead); const settingsRes = asResult(settingsRead); // a cut read is an error here, so the branch below fails CLOSED on it too
      // An empty set means "no private accounts exist"; a failed query means
      // "we could not find out". Both used to produce the same empty exclusion
      // list, and the second one published every private account's posts to the
      // global feed for that page. PostgREST reports such failures in `error`
      // rather than throwing, so the catch below never fires for them — inspect
      // both results explicitly and FAIL CLOSED.
      if (profRes.error || settingsRes.error) {
        lookupFailure = profRes.error ?? settingsRes.error;
        req.log.error(
          {
            profilesCode: (profRes.error as any)?.code,
            settingsCode: (settingsRes.error as any)?.code,
            err: lookupFailure,
          },
          "global feed: private-author lookup failed — refusing to serve an unfiltered page",
        );
      } else {
        for (const p of profRes.data ?? []) privateAuthorIdSet.add((p as any).id);
        for (const p of settingsRes.data ?? []) privateAuthorIdSet.add((p as any).user_id);
      }
    } catch (err) {
      lookupFailure = err ?? new Error("private-author lookup rejected");
      req.log.error(
        { err },
        "global feed: private-author lookup rejected — refusing to serve an unfiltered page",
      );
    }
    if (lookupFailure) {
      // Fail-closed: without the exclusion list every private account's posts
      // would surface to this page. A retryable 503 is the honest answer.
      sendError(res, "degraded_unavailable", "Feed privacy filter unavailable");
      return;
    }
  }
  const apart = await readBlockExclusions(svc, user.id); if (!apart.ok) { sendError(res, "degraded_unavailable", FEED_UNFILTERED); return; } const [hidden, closed] = leaveOutBoth(new Set(globalHiddenIds), new Set([...privateAuthorIdSet, ...apart.ids])); // a block closes both ways
  const choices = await choicesForRecommendations(svc, user.id), browse = (from?: number, to?: number) => {
  let q = svc
    .from("posts")
    .select(POST_COLUMNS)
    .is("trip_id", null)
    .eq("visibility", "public")
    .eq("status", "active")
    .eq("post_status", "published");
  if (before) q = q.lt("created_at", before);
  if (hidden.first) q = q.not("id", "in", hidden.first);
  if (closed.first) q = q.not("author_id", "in", closed.first); return pageOf(q, newestFirst(limit, from, to)); };
  // An app takes a short page as the end. Authors who are banned or suspended now, the choices of the reader, and what the address
  // of a read has no room for (lib/idParts.ts) are left out afterwards, so older windows are read until the page is full.
  const { data, error, cut }: ReadOn = await readUntilEnough<any>(browse, async (rows) => { const open = await readableNow(svc, user.id, rows.filter((post) => !hidden.rest.has(post.id) && !closed.rest.has(post.author_id))); return open && keepRecommendations(svc, user.id, open, recommendedPost, { choices }); }, { enough: limit, window: limit * 3, most: ROWS_PER_READ + hidden.rest.size }); if (!data && !error) { sendError(res, "degraded_unavailable", FEED_UNFILTERED); return; }
  if (error) {
    req.log.error({ err: error }, "Failed to list posts");
    sendError(res, "db_error", error.message);
    return;
  }

  const globalPosts: any[] = await withPlaceWords<any>(svc, ((data ?? []) as any[]).slice(0, limit), user.id); if (cut) globalFailed.note("posts", NOT_TO_THE_END);
  const globalPostIds = globalPosts.map((p) => p.id);
  const globalAuthorIds = [...new Set(globalPosts.map((p) => p.author_id))];

  // Batch-fetch authors
  let globalProfileMap: Record<string, any> = {};
  if (globalAuthorIds.length > 0) {
    const { data: profiles, error: profilesErr } = await svc
      .from("profiles")
      .select("id, handle, name, avatar_url, is_official")
      .in("id", globalAuthorIds);
    const allowedNames = await nameVisibilitySet(svc, globalAuthorIds); if (profilesErr) globalFailed.note("profiles", profilesErr); // §47: an unread author is named, not shown as no author
    for (const p of profiles ?? []) globalProfileMap[p.id] = sanitizeIdentity(p as any, allowedNames, user.id);
  }

  // Batch-fetch engagement + likedByMe + savedByMe + stampCount + isStampedByViewer
  // census-media §47 — the same defect and the same rule as the following feed above. The old block read the
  // cached like/comment/save columns and the viewer's rows in one Promise.all with every error discarded, so a
  // failed read served 0 counts and savedByMe/likedByMe false as if measured, and it counted stamps from an
  // unbounded row read PostgREST cuts at 1,000 rows. lib/postCounters.loadPostEngagement reads stamps,
  // comments and saves WHOLE and live (never the cached columns) plus the viewer's own rows; a read that fails
  // leaves its fields null on every post and names its table in failedSources.
  const globalEngMap = await loadPostEngagement(svc, globalPostIds, user.id, globalFailed);

  // Enrich with positioned @mention + #hashtag spans
  const globalSpansMap = globalPosts.length > 0
    ? await enrichPostSpans(svc, req, globalPosts, user.id)
    : {};

  // Batch-fetch structured media for global feed posts (fail-open)
  const globalMediaByPost: Record<string, any[]> = {};
  // census-media §47: an unread post_media is NAMED in failedSources and each post's `media` is null
  // (unknown) — not [] ("this post has no media"). A missing media list still never breaks the feed.
  let globalMediaUnread = false;
  if (globalPostIds.length > 0) {
    try {
      const { data: mediaRows, error: mediaErr } = await svc
        .from("post_media")
        .select(POST_MEDIA_FEED_COLUMNS + (await stampOverlayCol(svc)) + (await feedVariantCol(svc)))
        .in("post_id", globalPostIds)
        .eq("processing_status", "ready")
        .neq("moderation_status", "rejected");
      if (mediaErr) {
        globalMediaUnread = true;
        globalFailed.note("post_media", mediaErr);
      }
      for (const m of (mediaRows ?? []) as any[]) {
        if (!globalMediaByPost[m.post_id]) globalMediaByPost[m.post_id] = [];
        globalMediaByPost[m.post_id].push(m);
      }
    } catch (err) {
      // A THROWN client fault (a network reset); a resolved error is handled above.
      globalMediaUnread = true;
      globalFailed.note("post_media", err);
    }
  }

  // Hidden-Gem location protection (fail-closed).
  const globalGemCtx = await loadPostGemContext(svc, globalPosts); const globalFallback = await mediaUrlsFallback(svc, globalPosts, globalMediaByPost, globalMediaUnread); // 2026-10-24: as the following feed
  const mergedGlobal = globalPosts.map((p) => {
    const safe = withholdReleaseTiming(p.author_id === user.id ? p : gemProtectPost(mapPublicPost(p), globalGemCtx, user.id), user.id); // census-media MD79 (verifier F1): the author is never capped; F6: the release instant is the author's alone
    const pr = globalProfileMap[p.author_id];
    const eng = globalEngMap.get(p.id) ?? UNKNOWN_POST_ENGAGEMENT; // census-media §47: null is "could not be read", never 0/false
    const spans = (globalSpansMap as any)[p.id] ?? { tags: [], hashtagUsages: [] };
    return {
      ...safe,
      author: pr ? { id: pr.id, handle: pr.handle, name: pr.name, avatarUrl: pr.avatar_url ?? null, isOfficial: (pr.is_official as boolean) ?? false } : null,
      likeCount: eng.likeCount,
      commentCount: eng.commentCount,
      likedByMe: eng.likedByMe,
      saveCount: eng.saveCount,
      savedByMe: eng.savedByMe,
      stampCount: eng.stampCount,
      isStampedByViewer: eng.isStampedByViewer,
      canLike: true,
      canComment: true,
      canShare: true,
      tags: spans.tags,
      hashtagUsages: spans.hashtagUsages,
      media: projectedMedia(p.id, globalFallback, globalMediaUnread ? null : postMediaForViewer(filterPostMedia(globalMediaByPost[p.id] ?? []), p, user.id)),
    };
  });

  // ── Hashtag boost for followed hashtags ──────────────────────────────────────
  // Posts that share at least one hashtag with the viewer's followed set are
  // surfaced slightly higher.  This is a soft-boost (re-sort within the page),
  // not a hard filter — the feed always contains non-followed posts too.
  const boostedPostIds = new Set<string>();
  try {
    if (globalPostIds.length > 0) {
      const { data: followedRows, error: followedErr } = await svc
        .from("user_hashtag_follows")
        .select("hashtag_id")
        .eq("user_id", user.id);
      if (followedErr) globalFailed.note("user_hashtag_follows", followedErr); // census-media §47: the page is served unboosted, and that is said
      const followedHashtagIds = (followedRows ?? []).map((r: any) => r.hashtag_id as string);
      if (followedHashtagIds.length > 0) {
        const { data: matchRows, error: matchErr } = await readByPairs(globalPostIds, followedHashtagIds, (postIds, hashtagIds) => svc
          .from("hashtag_usage")
          .select("source_id")
          .eq("source_type", "post")
          .in("source_id", postIds)
          .in("hashtag_id", hashtagIds));
        if (matchErr) globalFailed.note("hashtag_usage", matchErr); // §47: as above — no boost, said
        for (const r of matchRows ?? []) boostedPostIds.add((r as any).source_id as string);
      }
    }
  } catch (err) { globalFailed.note("hashtag_usage", err); /* non-fatal — the feed is served without the boost, and that is said */ }

  const finalPosts = boostedPostIds.size === 0
    ? mergedGlobal
    : [
        ...mergedGlobal.filter((p) => boostedPostIds.has(p.id)).map((p) => ({ ...p, hashtagBoosted: true })),
        ...mergedGlobal.filter((p) => !boostedPostIds.has(p.id)),
      ];

  const languages = new Map(globalPosts.map((p) => [p.id, p.original_language])); res.status(200).json({ posts: liftLanguages(finalPosts, (p) => languages.get(p.id), choices), feed: "global", ...globalFailed.body() });
});

/* ===========================================================================
 * GET /trips/:tripId/posts  — a trip's feed
 * ===========================================================================
 * - requires a current place on the trip to view trip_only content (isLiveTripMember)
 * - returns active posts attached to that trip that the user may see:
 *     public (anyone who can load the trip) + trip_only (the trip's current people) + all their own
 *   excludes other users' private posts.
 */
router.get("/trips/:tripId/posts", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const tripId = req.params.tripId;
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) {
    sendError(res, "invalid_payload", "Invalid trip id");
    return;
  }
  if (!(await tripExists(client, tripId))) {
    sendError(res, "not_found", "Trip not found");
    return;
  }

  const accepted = await isLiveTripMember(client, tripId, user.id);

  // Non-members may only ever see public trip-attached posts; accepted members
  // additionally see trip_only. Nobody sees another user's private post.
  //
  // DELAYED-PUBLISH GATE. `status = 'active'` is what POST /posts writes for a
  // delayed-geotag post; the publication state lives in `post_status`, and this
  // feed read neither of them together. POST_COLUMNS has always SELECTED
  // post_status (the same "selected but never read" shape as the visibility
  // leak below it), so a pending post — content, city, venue label — reached
  // every trip member while its author was still standing at the place (§23/§37).
  //
  // Author-or-published, matching GET /posts/:postId, not the strict
  // `post_status = 'published'` of the Wall / global / following feeds: this
  // route deliberately shows a viewer their OWN posts (see the private branch
  // below), so a strict gate would hide the author's own pending post from
  // their own trip. PostgREST ANDs repeated `or=` params, so this composes with
  // the visibility `or` rather than replacing it.
  let q = client
    .from("posts")
    .select(POST_COLUMNS)
    .eq("trip_id", tripId)
    .eq("status", "active")
    .or(`post_status.eq.published,author_id.eq.${user.id}`)
    .order("created_at", { ascending: false })
    .limit(100);

  if (accepted) {
    // public + trip_only, plus own private
    q = q.or(
      `visibility.eq.public,visibility.eq.trip_only,and(visibility.eq.private,author_id.eq.${user.id})`,
    );
  } else {
    // public only, plus their own: an author reads their own post at any visibility, as on GET /posts/:postId
    q = q.or(`visibility.eq.public,and(visibility.eq.private,author_id.eq.${user.id}),and(visibility.eq.trip_only,author_id.eq.${user.id})`);
  }

  const { data, error } = await q;
  if (error) {
    req.log.error({ err: error }, "Failed to list trip posts");
    sendError(res, "db_error", error.message);
    return;
  }
  // In-memory re-check of the same predicate: a row fed past the query filter
  // (a widened `or`, a client that drops the param) must still never be served.
  const tripPosts: any[] = await withPlaceWords<any>(getServiceClient(), (data ?? []).filter(
    (p: any) => isPostPublished(p) || p.author_id === user.id,
  ), user.id);
  const tripPostIds = tripPosts.map((p) => p.id);
  const tripAuthorIds = [...new Set(tripPosts.map((p) => p.author_id))];

  const tripSvc = getServiceClient(); const tripFailed = new FailedSources(req.log, "trip feed"); // census-media §47: every read this feed could not make is named in failedSources
  let tripProfileMap: Record<string, any> = {};
  if (tripSvc && tripAuthorIds.length > 0) {
    const { data: profiles, error: profilesErr } = await tripSvc
      .from("profiles").select("id, handle, name, avatar_url, is_official").in("id", tripAuthorIds);
    const allowedNames = await nameVisibilitySet(tripSvc, tripAuthorIds); if (profilesErr) tripFailed.note("profiles", profilesErr); // §47: an unread author is named
    for (const p of profiles ?? []) tripProfileMap[p.id] = sanitizeIdentity(p as any, allowedNames, user.id);
  }

  // census-media §47 — the same defect and the same rule as GET /posts above. The old block read the cached
  // like/comment/save columns and the viewer's rows in one Promise.all with every error discarded (so a failed
  // read served 0 counts and savedByMe/likedByMe false as if measured) and counted stamps from an unbounded row
  // read PostgREST cuts at 1,000 rows — this feed serves up to 100 posts, so a busy trip was undercounted.
  // lib/postCounters.loadPostEngagement reads stamps, comments and saves WHOLE and live, plus the viewer's own
  // rows; a read that fails leaves its fields null on every post and names its table in failedSources.
  // Without a service client nothing can be read: every value is unknown, and that is named too.
  if (!tripSvc && tripPosts.length > 0) tripFailed.note("service_client", new Error("service client unavailable"));
  const tripEngMap: Map<string, PostEngagement> = tripSvc
    ? await loadPostEngagement(tripSvc, tripPostIds, user.id, tripFailed)
    : new Map();
  // Every post has an entry when the client exists; UNKNOWN_POST_ENGAGEMENT below covers the rest.
  // Nothing here widens what a viewer is served — the membership read above still decides trip_only —
  // it only stops an unread value being served as a measured one.

  // Enrich with positioned @mention + #hashtag spans
  const tripSpansMap = (tripSvc && tripPosts.length > 0)
    ? await enrichPostSpans(tripSvc, req, tripPosts, user.id)
    : {};

  // Batch-fetch structured media for trip posts (fail-open)
  const tripMediaByPost: Record<string, any[]> = {};
  // census-media §47: an unread post_media is NAMED in failedSources and each post's `media` is null
  // (unknown) — not [] ("this post has no media"). A missing media list still never breaks the feed.
  let tripMediaUnread = false;
  if (tripSvc && tripPostIds.length > 0) {
    try {
      const { data: mediaRows, error: mediaErr } = await tripSvc
        .from("post_media")
        .select(POST_MEDIA_FEED_COLUMNS + (await stampOverlayCol(tripSvc)) + (await feedVariantCol(tripSvc)))
        .in("post_id", tripPostIds)
        .eq("processing_status", "ready")
        .neq("moderation_status", "rejected");
      if (mediaErr) {
        tripMediaUnread = true;
        tripFailed.note("post_media", mediaErr);
      }
      for (const m of (mediaRows ?? []) as any[]) {
        if (!tripMediaByPost[m.post_id]) tripMediaByPost[m.post_id] = [];
        tripMediaByPost[m.post_id].push(m);
      }
    } catch (err) {
      // A THROWN client fault (a network reset); a resolved error is handled above.
      tripMediaUnread = true;
      tripFailed.note("post_media", err);
    }
  }

  const tripFallback = tripSvc ? await mediaUrlsFallback(tripSvc, tripPosts, tripMediaByPost, tripMediaUnread) : new Map(); const mergedTrip = tripPosts.map((p) => { // 2026-10-24: as the following feed
    const pr = tripProfileMap[p.author_id];
    const eng = tripEngMap.get(p.id) ?? UNKNOWN_POST_ENGAGEMENT; // census-media §47: null is "could not be read", never 0/false
    const spans = (tripSpansMap as any)[p.id] ?? { tags: [], hashtagUsages: [] };
    // public: any authenticated user; trip_only: accepted members only; private: no public engagement
    const canEngage = p.visibility === "public" || (p.visibility === "trip_only" && accepted);
    return {
      ...(p.author_id === user.id ? p : withholdReleaseTiming(mapPublicPost(p), user.id)), // F6: the release instant is the author's alone; census-media §42: the Wall's redactor, applied to everyone but the author. This reader served location_name, and a public_location_label that stored the venue for trusted_circle_only posts written before §36, whatever the owner's location mode
      author: pr ? { id: pr.id, handle: pr.handle, name: pr.name, avatarUrl: pr.avatar_url ?? null, isOfficial: (pr.is_official as boolean) ?? false } : null,
      likeCount: eng.likeCount,
      commentCount: eng.commentCount,
      likedByMe: eng.likedByMe,
      saveCount: eng.saveCount,
      savedByMe: eng.savedByMe,
      stampCount: eng.stampCount,
      isStampedByViewer: eng.isStampedByViewer,
      canLike: canEngage,
      canComment: canEngage,
      canShare: canEngage,
      tags: spans.tags,
      hashtagUsages: spans.hashtagUsages,
      media: projectedMedia(p.id, tripFallback, tripMediaUnread ? null : postMediaForViewer(filterPostMedia(tripMediaByPost[p.id] ?? []), p, user.id)),
    };
  });

  res.status(200).json({ posts: mergedTrip, isMember: accepted, ...tripFailed.body() });
});

/* ===========================================================================
 * GET /posts/pending  — author's own pending posts
 * ===========================================================================
 * Must be registered BEFORE any /posts/:postId route so Express does not
 * treat the literal "pending" as a :postId parameter.
 * `posts`: the caller's posts in (pending_location_exit, pending_delay, pending_safety_review).
 * `canceled`: those they cancelled and may post again; null when they could not be read.
 */
router.get("/posts/pending", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { data, error } = await client
    .from("posts")
    .select(PENDING_POST_COLUMNS)
    .eq("author_id", user.id)
    .eq("status", "active")
    .in("post_status", ["pending_location_exit", "pending_delay", "pending_safety_review"])
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) {
    req.log.error({ err: error }, "Failed to load pending posts");
    sendError(res, "db_error", error.message);
    return;
  }
  const canceled = await client.from("posts").select(PENDING_POST_COLUMNS).eq("author_id", user.id).eq("status", "active").eq("post_status", "canceled").order("created_at", { ascending: false }).limit(100); if (canceled.error) req.log.error({ err: canceled.error }, "Failed to load canceled posts"); res.status(200).json({ canceled: canceled.error ? null : canceled.data ?? [], posts: await withPostMedia(getServiceClient() ?? client, (data ?? []).map((post: any) => ({ ...post, decision_needed: decisionNeeded(post) }))) });
});

/* ===========================================================================
 * GET /posts/liked-by-me  — compact list of the current user's stamped post IDs
 *
 * Used by the client-side liked-posts cache to pre-warm on auth so 'liked by
 * me' heart indicators are correct from the first feed paint.
 *
 * Reads from content_stamps (unified write path since Task 3047) so the result
 * is always consistent with POST /posts/:postId/like and POST /stamps.
 *
 * Query params:
 *   limit  — max rows to return (default 500, capped at 500)
 *
 * Response: { postIds: string[] }
 * ===========================================================================
 */
router.get("/posts/liked-by-me", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const rawLimit = parseInt((req.query.limit as string) ?? "500", 10);
  const limit = isNaN(rawLimit) || rawLimit < 1 ? 500 : Math.min(rawLimit, 500);

  // A stamp given in Watch is the post's stamp (lib/postStamps.ts), so it is one
  // of these. Each post is answered once, the newest stamp first. A hidden gem
  // stamped from a media page is stored under the same type as those older Watch
  // stamps, and is no post: it is left out.
  //
  // `error` covers every read behind the list: a part of it is no answer.
  const { data, error } = await readStampedPostIds(sc, user.id, limit);

  if (error) {
    req.log.error({ err: error }, "Failed to fetch liked-by-me post IDs");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(200).json({ postIds: data ?? [] });
});

/* ===========================================================================
 * GET /posts/saved-by-me  — compact list of the current user's saved post IDs
 *
 * Used by the client-side saved-posts cache to pre-warm on auth so bookmark
 * indicators are correct from the first feed paint without a round-trip.
 *
 * Queries post_saves filtered by user_id, ordered by created_at DESC so the
 * most-recently saved posts are included first when the result is capped.
 *
 * Query params:
 *   limit  — max rows to return (default 500, capped at 500)
 *
 * Response: { postIds: string[] }
 * ===========================================================================
 */
router.get("/posts/saved-by-me", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const rawLimit = parseInt((req.query.limit as string) ?? "500", 10);
  const limit = isNaN(rawLimit) || rawLimit < 1 ? 500 : Math.min(rawLimit, 500);

  const { data, error } = await sc
    .from("post_saves")
    .select("post_id")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    req.log.error({ err: error }, "Failed to fetch saved-by-me post IDs");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(200).json({ postIds: (data ?? []).map((r: { post_id: string }) => r.post_id) });
});

/* ===========================================================================
 * GET /posts/:postId  — single post fetch (author sees own pending; others
 * only see published posts)
 * ===========================================================================
 */
// The check uses the detail audience without fetching the post's contents,
// media, saves or counts. No read reserves permission for a later write.
const POST_SHARE_FIELDS = "id, author_id, visibility, trip_id, post_status, deleted_at, sharing_disabled, reposting_disabled";
function postSharePolicy(post: {sharing_disabled?: boolean; reposting_disabled?: boolean; visibility: string}, isAuthor: boolean, eligible: boolean) {
  const canShare = eligible && post.visibility !== "private" && (isAuthor || post.sharing_disabled === false);
  return {canShare, canRepost: canShare && (isAuthor || post.reposting_disabled === false)};
}

router.get("/posts/:postId", async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const shareCheck = req.query.check === "share";
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data, error } = await sc
    .from("posts")
    .select(shareCheck ? POST_SHARE_FIELDS : POST_COLUMNS + ", deleted_at, sharing_disabled, reposting_disabled")
    .eq("id", postId)
    .eq("status", "active")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data) { sendError(res, "not_found", "Post not found"); return; }

  const { sharing_disabled, reposting_disabled, ...found } = data as any, [post] = shareCheck ? [found] : await withPlaceWords<any>(sc, [found], user.id);
  if (post.deleted_at != null || !(await filterCurrentPostAuthors(sc, user.id, [post])).length) {
    sendError(res, "not_found", "Post not found"); return;
  }
  const isAuthor = post.author_id === user.id;
  const isPublished = !post.post_status || post.post_status === "published";

  if (!isPublished && !isAuthor) {
    sendError(res, "not_found", "Post not found");
    return;
  }
  if (!isAuthor && isExcluded(await readPairExclusion(sc, user.id, post.author_id), post.author_id)) { sendError(res, "not_found", "Post not found"); return; }
  // VISIBILITY. The read above uses the SERVICE client, so RLS is bypassed and
  // this is the only thing standing between a post id and its contents.
  // POST_COLUMNS has always selected `visibility` and `trip_id`; nothing read
  // them, so any authenticated user holding an id received private and
  // trip_only posts in full.
  //
  // The membership query runs ONLY for a trip_only post viewed by a non-author
  // (see needsTripMembershipCheck) — author and public reads cost no extra
  // round trip. It uses the USER client, matching checkEngagePermission, so
  // membership is evaluated under the viewer's own RLS rather than bypassed.
  //
  // A refusal answers not_found rather than forbidden: forbidden would confirm
  // that a private post with this id exists, which is itself a disclosure to
  // someone who may only be guessing ids.
  const viewerIsTripMember = needsTripMembershipCheck(post, user.id)
    ? await isLiveTripMember(client, post.trip_id, user.id)
    : false;

  // followers_only posts are readable by the author's followers. Resolve the
  // follow relationship only when the tier actually needs it (needsFollowerCheck)
  // — author/public/private/trip_only reads cost no extra round trip. The USER
  // client is used (matching the membership check) so the follow row is read
  // under the viewer's own RLS rather than bypassed.
  const viewerIsFollower = needsFollowerCheck(post, user.id)
    ? await (async () => {
        const { data: followRow, error: followErr } = await client
          .from("user_follows")
          .select("follower_id")
          .eq("follower_id", user.id)
          .eq("following_id", post.author_id)
          .maybeSingle();
        return followErr ? null : !!followRow; // census-media §47: unread is not "not a follower"
      })()
    : false; if (viewerIsFollower === null) { sendError(res, "degraded_unavailable", "Could not check whether you follow this author. Please try again."); return; }

  const decision = decidePostReadable(post, user.id, viewerIsTripMember, viewerIsFollower);
  if (!decision.readable) {
    req.log.info(
      { postId, viewerId: user.id, reason: decision.reason },
      "post read refused by visibility gate",
    );
    sendError(res, "not_found", "Post not found");
    return;
  }

  // Unlike reading their own post, sharing a trip-only post also requires
  // current trip membership for the author, as on the receipt route.
  const canEngage = post.visibility !== "private" && (post.visibility !== "trip_only"
    || viewerIsTripMember || (isAuthor && !!post.trip_id && await isLiveTripMember(client, post.trip_id, user.id)));
  const sharing = postSharePolicy({ visibility: post.visibility, sharing_disabled, reposting_disabled }, isAuthor, canEngage && isPublished);
  if (shareCheck) {
    res.json({id:post.id, ...sharing});
    return;
  }

  const [savedRes, mediaRes, stampCountRes, commentCountRes, myStampRes, featuredRes, authorRes, allowedNames, saveCountRes] = await Promise.all([
    sc.from("post_saves").select("post_id").eq("post_id", postId).eq("user_id", user.id).maybeSingle(),
    sc.from("post_media")
      .select("id, media_type, public_url, thumbnail_url, duration_seconds, width, height, sort_order, processing_status, moderation_status" + (await stampOverlayCol(sc)) + (await feedVariantCol(sc)))
      .eq("post_id", postId)
      .eq("processing_status", "ready")
      .order("sort_order", { ascending: true }),
    countPostStamps(sc, [postId]).then((r) => (r.ok ? { count: r.value, error: null } : { count: null, error: r.error })), // in Watch and here, a person once (lib/postStamps.ts)
    sc.from("posts_comments").select("id", { count: "exact", head: true }).eq("post_id", postId).is("deleted_at", null),
    sc.from("content_stamps").select("id").eq("user_id", user.id).in("entity_type", POST_STAMP_TYPES).eq("entity_id", postId).limit(1).maybeSingle(),
    sc.from("portava_featured")
      .select("category, featured_at")
      .eq("post_id", postId)
      .eq("status", "live")
      .order("featured_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    sc.from("profiles").select("id, handle, name, avatar_url, is_official").eq("id", post.author_id).maybeSingle(),
    nameVisibilitySet(sc, [post.author_id]), sc.from("post_saves").select("post_id", { count: "exact", head: true }).eq("post_id", postId), // census-media §47: the LIVE save count
  ]); const singleFailed = new FailedSources(req.log, "post read"); const unread = (r: { error?: unknown }, source: string) => (r.error ? (singleFailed.note(source, r.error), true) : false); // census-media §47: a failed read below is null and NAMED — never 0, never false
  const rawMedia = unread(mediaRes, "post_media") ? null : mediaRes.data; const featuredRow = unread(featuredRes, "portava_featured") ? null : featuredRes.data; const authorProfile = unread(authorRes, "profiles") ? null : authorRes.data;
  // Filter out moderated items; preserve backward-compat mediaUrls field on the base object
  // `feed_url` mirrors filterPostMedia() — see the contract note there. Detail views load the ORIGINAL, so
  // this is projected for shape-consistency with the feed endpoints rather than because this surface should
  // render it. An unread post_media is `media: null` (unknown), never [] (census-media §47).
  const media = rawMedia === null ? null : ((rawMedia ?? []) as any[])
    .filter((m: any) => m.moderation_status !== "rejected" && m.moderation_status !== "flagged")
    .map((m: any) => ({
      id:                m.id,
      media_type:        m.media_type,
      url:               m.public_url,
      feed_url:          m.feed_url ?? null,
      thumbnail_url:     m.thumbnail_url ?? null,
      duration_seconds:  m.duration_seconds ?? null,
      width:             m.width ?? null,
      height:            m.height ?? null,
      sort_order:        m.sort_order ?? 0,
      processing_status: m.processing_status,
      stamp_overlay:     m.stamp_overlay ?? null,
    }));

  const detailFallback = await mediaUrlsFallback(sc, [post], { [postId]: (rawMedia ?? []) as any[] }, rawMedia === null); // 2026-10-24 (video playback, part A) — and: Hidden-Gem location protection (fail-closed) for non-author reads.
  const singlePostGemCtx = isAuthor ? null : await loadPostGemContext(sc, [post]);
  const base = isAuthor
    ? post
    : withholdReleaseTiming(gemProtectPost(mapPublicPost(post), singlePostGemCtx!, user.id), user.id); // F6: the release instant is the author's alone
  const featuredByPortava = featuredRow
    ? { category: (featuredRow as any).category, featuredAt: (featuredRow as any).featured_at }
    : null;

  // Build author object matching the shape used by feed endpoints.
  // Universal display-name rule: show real name only when the author opted in or is the viewer.
  const ap = authorProfile as any | null;
  const nameOk = ap && (ap.id === user.id || allowedNames.has(ap.id as string));
  const author = ap
    ? { id: ap.id, handle: ap.handle, name: nameOk ? (ap.name ?? null) : null, avatarUrl: ap.avatar_url ?? null, isOfficial: (ap.is_official as boolean) ?? false }
    : null;

  res.status(200).json({
    ...base,
    ...(await enrichPostSpans(sc, req, [post], user.id))[post.id],
    author,
    // likeCount derives from content_stamps so it stays consistent with compat
    // like writes — posts.like_count is no longer updated in this write path.
    likeCount: unread(stampCountRes, "content_stamps") ? null : (stampCountRes.count ?? null),
    // Read the live comments table rather than relying on the cached posts
    // counter; older comments can exist while that denormalized value is stale.
    commentCount: unread(commentCountRes, "posts_comments") ? null : (commentCountRes.count ?? null),
    saveCount: unread(saveCountRes, "post_saves") ? null : (saveCountRes.count ?? null), // census-media §47: live, as commentCount — not the cached save_count
    likedByMe: unread(myStampRes, "content_stamps") ? null : !!myStampRes.data,
    savedByMe: unread(savedRes, "post_saves") ? null : !!savedRes.data,
    stampCount: stampCountRes.error ? null : (stampCountRes.count ?? null),
    isStampedByViewer: myStampRes.error ? null : !!myStampRes.data,
    media: projectedMedia(postId, detailFallback, postMediaForViewer(media, post, user.id)),
    canLike: canEngage,
    canComment: canEngage,
    canShare: sharing.canShare,
    featuredByPortava, ...singleFailed.body(), // census-media §47: last, so every unread() above has run
  });
});

/* ===========================================================================
 * PATCH /posts/:postId/location-privacy  — change privacy mode
 * ===========================================================================
 * Author-only: new mode, post_status and publish_eligible_at, and a privacy_changed event. Also posts a cancelled post again, never one under review (lib/authorRelease).
 * Mode `hidden` is the app's "Make private" for a waiting post: the post is saved for its author alone, not published to its old audience.
 */
router.patch("/posts/:postId/location-privacy", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const nowMs = Date.now();
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const parsed = locationPrivacyPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const { locationPrivacyMode: newMode, publishAfterTime } = parsed.data; if (!(await neighborhoodOnlyModePermitted(getServiceClient(), newMode))) { sendError(res, "feature_disabled", NEIGHBORHOOD_ONLY_DISABLED_MESSAGE); return; } // census-media §36, as the create

  const { data: existing, error: loadErr } = await client
    .from("posts")
    .select("id, author_id, trip_id, canonical_place_id, created_at, visibility, status, post_status, location_privacy_mode, location_sensitivity_level, location_lat, location_lng, geofence_radius_meters")
    .eq("id", postId)
    .eq("status", "active")
    .maybeSingle();
  if (loadErr) { sendError(res, "db_error", loadErr.message); return; }
  if (!existing) { sendError(res, "not_found", "Post not found"); return; }
  if ((existing as any).author_id !== user.id) {
    sendError(res, "forbidden", "Only the author can change location privacy");
    return;
  }

  // Cannot change privacy on posts that are already published
  const currentStatus = (existing as any).post_status as string;
  if (currentStatus === "published" || currentStatus === "expired") {
    sendError(res, "invalid_payload", `Cannot change privacy on a ${currentStatus} post`);
    return;
  } if (newMode === "delayed_until_time" && !publishAfterTime && currentStatus === "canceled") { sendError(res, "invalid_payload", "Choose a time for this post."); return; } const refused = await whyNotOut(client, existing as any, req.log); if (refused) { sendError(res, refused.code, refused.message); return; }

  const patch: Record<string, unknown> = { location_privacy_mode: newMode, ...datePostedAgain(currentStatus, nowMs) };
  if (newMode === "delayed_until_exit") {
    const at = existing as unknown as { location_lat: number | null; location_lng: number | null; geofence_radius_meters: number | null };
    Object.assign(patch, waitingColumns({ lat: at.location_lat, lng: at.location_lng }, at.geofence_radius_meters ?? 0), { location_privacy_mode: modeOfWaitingAgain((existing as any).location_privacy_mode, currentStatus) });

  } else if (newMode === "delayed_until_time" && publishAfterTime) {
    patch.post_status = "pending_delay";
    patch.publish_eligible_at = publishAfterTime;
    patch.publish_after_time = publishAfterTime;
  } else if (newMode === "none" || newMode === "hidden" || newMode === "city_only" || newMode === "trusted_circle_only" || newMode === "neighborhood_only") {
    patch.post_status = "published";
    patch.published_at = new Date(nowMs).toISOString();
    patch.publish_eligible_at = null;
  }
  if (newMode === "hidden") { patch.visibility = "private"; if (!(await withdrawPassportCopy(client, existing as any, req.log))) { sendError(res, "db_error", "passport copy"); return; } } // audience and release are ONE write below; the passport's copy, which has an audience of its own, goes first, so that a failure leaves the post waiting and nothing shown
  const { data: updated, error: updateErr } = await client
    .from("posts")
    .update(patch)
    .eq("id", postId)
    .eq("author_id", user.id).eq("post_status", currentStatus as never) // the publisher may have been quicker
    .select(POST_COLUMNS)
    .single();
  if (updateErr) { if (newMode === "hidden") await returnPassportCopy(client, existing as any, req.log); const why = refusedWrite(updateErr); sendError(res, why.code, why.message); return; }

  const sc = getServiceClient();
  if (sc) {
    await logDelayedEvent(sc, postId, user.id, "privacy_changed", {
      metadata: { new_mode: newMode, new_status: patch.post_status },
    }); if (patch.post_status === "published") await afterRelease(sc, postId, req.log);
    await invalidateCompassCache(sc, user.id, "post_privacy_change");
    // The new setting decides whether this post's place belongs on the shared
    // list: it is added now, or what the post had added is taken away. Only a
    // place the post is listed under opens a public day.
    const place = await syncPostPlace(sc, postId);
    if (place.listed && place.placeId) {
      await ensurePlaceDay(
        sc,
        place.placeId,
        new Date((updated as any).created_at ?? nowMs),
      );
    }
  }

  res.status(200).json(await withPostMediaOne(getServiceClient() ?? client, updated));
});

/* ===========================================================================
 * POST /posts/:postId/publish-now-without-location  — publish without the place, its town and its country
 * ===========================================================================
 */
router.post("/posts/:postId/publish-now-without-location", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const nowMs = Date.now();
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const { data: existing, error: loadErr } = await client
    .from("posts")
    .select("id, author_id, trip_id, canonical_place_id, created_at, visibility, status, post_status, category, content")
    .eq("id", postId)
    .eq("status", "active")
    .maybeSingle();
  if (loadErr) { sendError(res, "db_error", loadErr.message); return; }
  if (!existing) { sendError(res, "not_found", "Post not found"); return; }
  if ((existing as any).author_id !== user.id) {
    sendError(res, "forbidden", "Only the author can publish this post");
    return;
  } const refused = await whyNotOut(client, existing as any, req.log); if (refused) { sendError(res, refused.code, refused.message); return; }
  const tag = await client.from("pulse_geo_tags").update({ location_visibility: "no_location", city: null, district: null, country: null, country_code: null, venue_name: null, display_label: null }).eq("post_id", postId); if (tag.error) { sendError(res, "db_error", tag.error.message); return; } // Pulse's copy of the place goes first, so that a failure leaves the post waiting and nothing shown
  const now = new Date(nowMs).toISOString();
  const { data: updated, error: updateErr } = await client
    .from("posts")
    .update({
      post_status: "published", ...datePostedAgain((existing as any).post_status, nowMs),
      published_at: now, ...wordsWithoutGem(existing as any),
      location_privacy_mode: "hidden",
      // Strip public coordinates and the place — this post publishes without location
      canonical_place_id: null, public_lat: null,
      public_lng: null,
      public_location_label: null,
      venue_name: null, location_name: null, location_city: null, location_country: null, // the town too: the app promises "without showing your location". The author keeps the place on their own passport card
    })
    .eq("id", postId)
    .eq("author_id", user.id).eq("post_status", (existing as any).post_status) // the publisher may have been quicker
    .select(POST_COLUMNS)
    .single();
  if (updateErr) { const why = refusedWrite(updateErr); sendError(res, why.code, why.message); return; }

  const sc = getServiceClient();
  if (sc) {
    await logDelayedEvent(sc, postId, user.id, "publish_without_location", {
      metadata: { published_at: now },
    }); if ((existing as any).post_status !== "published") await afterRelease(sc, postId, req.log);
    // The place goes with the location: whatever only this post had put on the
    // shared list, which everybody sees, is taken off it before this says it is
    // done. If that fails the exact point is still there, so the answer is not a
    // success. The post is already published without its location by then, and
    // asking again repeats only what is left to do.
    if (!(await withdrawPostPlace(sc, postId))) {
      sendError(res, "degraded_unavailable",
        "Your post is published without its location, but the place it had added could not be removed yet. Please try again.");
      return;
    }
  }

  res.status(200).json(await withPostMediaOne(getServiceClient() ?? client, updated));
});

/* ===========================================================================
 * POST /posts/:postId/cancel-delayed-publish  — cancel a post that waits; its author may edit it and post it again
 * ===========================================================================
 */
router.post("/posts/:postId/cancel-delayed-publish", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const { data: existing, error: loadErr } = await client
    .from("posts")
    .select("id, author_id, visibility, post_status")
    .eq("id", postId)
    .eq("status", "active")
    .maybeSingle();
  if (loadErr) { sendError(res, "db_error", loadErr.message); return; }
  if (!existing) { sendError(res, "not_found", "Post not found"); return; }
  if ((existing as any).author_id !== user.id) {
    sendError(res, "forbidden", "Only the author can cancel this post");
    return;
  } const refused = whyNotCancelled((existing as any).post_status); if (refused) { sendError(res, refused.code, refused.message); return; }
  if (!(await withdrawPassportCopy(client, existing as any, req.log))) { sendError(res, "degraded_unavailable", "This post could not be cancelled. It is still waiting. Please try again."); return; } // the copy first: whoever is told "cancelled" has nothing left to see
  const { data: updated, error: updateErr } = await client
    .from("posts")
    .update({ post_status: "canceled" })
    .eq("id", postId)
    .eq("author_id", user.id).eq("post_status", (existing as any).post_status) // the publisher may have been quicker
    .select(POST_COLUMNS)
    .single();
  if (updateErr) { await returnPassportCopy(client, existing as any, req.log); const why = refusedWrite(updateErr); sendError(res, why.code, why.message); return; }

  const sc = getServiceClient();
  if (sc) {
    await logDelayedEvent(sc, postId, user.id, "canceled"); await syncPostPlace(sc, postId);
    await invalidateCompassCache(sc, user.id, "delayed_post_cancel");
  }

  res.status(200).json(await withPostMediaOne(getServiceClient() ?? client, updated));
});

/* ===========================================================================
 * POST /posts/:postId/location-event  — generic mobile telemetry append
 * ===========================================================================
 */
router.post("/posts/:postId/location-event", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const { eventType, lat, lng, metadata } = req.body ?? {};
  const allowedEventTypes = ["created_pending","exit_detected","published","canceled","privacy_changed","publish_without_location","geotag_credit_awarded","credit_rate_limited","worker_skipped"] as const;
  if (!eventType || !allowedEventTypes.includes(eventType)) {
    sendError(res, "invalid_payload", "Invalid or missing eventType");
    return;
  }

  // Verify ownership — only the author can append location events
  const { data: existing } = await client
    .from("posts")
    .select("id, author_id")
    .eq("id", postId)
    .eq("status", "active")
    .maybeSingle();
  if (!existing) { sendError(res, "not_found", "Post not found"); return; }
  if ((existing as any).author_id !== user.id) {
    sendError(res, "forbidden", "Only the author can log events for this post");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  await logDelayedEvent(sc, postId, user.id, eventType, {
    lat: typeof lat === "number" ? lat : undefined,
    lng: typeof lng === "number" ? lng : undefined,
    metadata: metadata && typeof metadata === "object" ? metadata : undefined,
  });

  res.status(201).json({ ok: true });
});

/* ===========================================================================
 * PATCH /posts/:postId  — author-only edit
 * ===========================================================================
 */
router.patch("/posts/:postId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const postId = req.params.postId;
  const parsed = updatePostSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  // Load the existing row (service role) to check ownership + cross-field rules.
  const { data: existing, error: loadErr } = await client
    .from("posts")
    .select("id, author_id, trip_id, visibility, content, status, post_status")
    .eq("id", postId)
    .maybeSingle();
  if (loadErr) {
    req.log.error({ err: loadErr }, "Failed to load post for update");
    sendError(res, "db_error", loadErr.message);
    return;
  }
  if (!existing || (existing as any).status === "deleted") { // deleted is final here, whoever deleted it
    sendError(res, "not_found", "Post not found");
    return;
  }
  if (existing.author_id !== user.id) {
    sendError(res, "forbidden", "Only the author can edit this post");
    return;
  }

  // If changing visibility to trip_only, the post must have a trip.
  const nextVisibility = parsed.data.visibility ?? existing.visibility;
  if (nextVisibility === "trip_only" && !existing.trip_id) {
    sendError(res, "invalid_payload", "Cannot set trip_only on a standalone post");
    return;
  }

  const patch: Record<string, unknown> = { updated_by: user.id };
  if (parsed.data.content !== undefined) { if (parsed.data.content !== existing.content && !(await noteRetiringNames(client, existing as any))) { sendError(res, 'degraded_unavailable', CAPTION_NOT_CHANGED_MESSAGE); return; } patch.content = parsed.data.content; }
  if (parsed.data.mediaUrls !== undefined) { const mediaHold = await postMediaModerationHold(getServiceClient(), parsed.data.mediaUrls); if (mediaHold.state !== "clear") { sendError(res, mediaHold.state === "held" ? "conflict" : "degraded_unavailable", mediaHold.state === "held" ? POST_MEDIA_HELD_MESSAGE : POST_MEDIA_UNREADABLE_MESSAGE); return; } const editPlan = planPostMediaUploads(parsed.data.mediaUrls, user.id); if (!editPlan.ok) { sendError(res, editPlan.code, editPlan.message); return; } if (editPlan.uploads.length > 0) { sendError(res, "invalid_payload", EDIT_CANNOT_ADD_UPLOADS_MESSAGE); return; } patch.media_urls = parsed.data.mediaUrls; } // 2026-10-24: after the hold, an edit may carry external references only — uploads are rows, attached at create (2083); census-media MD269 (a), lead ruling D-82: an edit cannot put held media into a post either
  if (parsed.data.visibility !== undefined) patch.visibility = parsed.data.visibility;
  if (parsed.data.status !== undefined) { if (parsed.data.status === "active") { const held = await hiddenByModerator(client, existing as any); if (held) { sendError(res, held === "unreadable" ? "degraded_unavailable" : "forbidden", held === "unreadable" ? "Could not check this post. Please try again." : "A moderator hid this post."); return; } } patch.status = parsed.data.status; }
  if (parsed.data.category !== undefined) patch.category = parsed.data.category ?? null;

  const { data, error } = await client
    .from("posts")
    .update(patch)
    .eq("id", postId)
    .eq("author_id", user.id).neq("status", "deleted") // belt-and-suspenders ownership guard; removed meanwhile: not brought back
    .select(POST_COLUMNS)
    .single();

  if (error) {
    req.log.error({ err: error }, "Failed to update post");
    sendError(res, "db_error", error.message);
    return;
  }
  if (nextVisibility !== existing.visibility) { const copy = await client.from("passport_postcards").update({ visibility: nextVisibility }).eq("post_id", postId).eq("user_id", user.id).eq("visibility", existing.visibility); if (copy.error) req.log.warn({ err: copy.error, postId }, "the passport's copy keeps its old audience"); const opened = existing.visibility !== "public" ? getServiceClient() : null; if (opened) await afterRelease(opened, postId, req.log); } // so that a post opened to more people is met in the passport too, and earns what it did not while fewer could see it. Nobody meets more of the copy than of the post, also if this fails (lib/postcardRelease); a copy with an audience of its own keeps it
  if (parsed.data.visibility !== undefined || parsed.data.status !== undefined) { const placeSc = getServiceClient(); if (placeSc) await syncPostPlace(placeSc, postId); } // who may see the post changed, so its place joins the shared list or leaves it. Next: record edit history when caption/body content changes (non-fatal fire-and-forget)
  if (parsed.data.content !== undefined && (existing as any).content !== parsed.data.content) {
    const sc = getServiceClient();
    if (sc) {
      // ISSUED, not merely constructed. This was `void sc.from(…).insert({…})`,
      // and PostgrestBuilder is a THENABLE, not a promise — it calls `_fetch`
      // inside `then()`. So no post_edits row was ever written, which made
      // GET /posts/:postId/edit-history permanently empty for every author and
      // held CreatorActivityScoreService's `maintenance` component (its only
      // source is post_edits) at zero for everyone.
      //
      // Still fire-and-forget: the post update is already committed and an
      // audit row must not fail the edit. But a failure is logged — this is the
      // only record that the caption changed.
      void sc
        .from("post_edits")
        .insert({
          post_id: postId,
          user_id: user.id,
          old_content: (existing as any).content ?? null,
          new_content: parsed.data.content,
        })
        .then(
          (r: { error?: unknown } | null | undefined) => {
            if (r?.error) {
              req.log?.warn?.(
                { err: r.error, postId },
                "post edit-history write failed (non-fatal)",
              );
            }
          },
          (err: unknown) => {
            req.log?.warn?.({ err, postId }, "post edit-history write threw (non-fatal)");
          },
        );
    }
  }

  // Content translation: when caption changes, invalidate stale cache and
  // re-detect source language — fire-and-forget.
  if (parsed.data.content !== undefined && parsed.data.content !== (existing as any).content) {
    const scTx = getServiceClient();
    if (scTx) {
      invalidateContentTranslations(scTx, 'post', postId).catch(() => {});
      if (parsed.data.content.trim()) {
        detectAndStoreLanguage(scTx, 'post', postId, parsed.data.content, req.log).catch(() => {});
      }
    }
  }

  res.status(200).json(await withPostMediaOne(getServiceClient() ?? client, data));
});

/* ===========================================================================
 * DELETE /posts/:postId  — author-only soft delete
 * ===========================================================================
 * Soft delete (status=deleted, deleted_at=now) so feeds hide it but the row is
 * retained for moderation/audit. Author only.
 */
router.delete("/posts/:postId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const postId = req.params.postId;

  const { data: existing, error: loadErr } = await client
    .from("posts")
    .select("id, author_id")
    .eq("id", postId)
    .maybeSingle();
  if (loadErr) {
    sendError(res, "db_error", loadErr.message);
    return;
  }
  if (!existing) {
    sendError(res, "not_found", "Post not found");
    return;
  }
  if (existing.author_id !== user.id) {
    sendError(res, "forbidden", "Only the author can delete this post");
    return;
  }

  const { error } = await client
    .from("posts")
    .update({ status: "deleted", deleted_at: new Date().toISOString(), updated_by: user.id })
    .eq("id", postId)
    .eq("author_id", user.id);

  if (error) {
    req.log.error({ err: error }, "Failed to delete post");
    sendError(res, "db_error", error.message);
    return;
  }

  // Invalidate compass feed cache — await so stale content is never served after 204
  await invalidateCompassCache(getServiceClient(), user.id, "post_delete"); { const placeSc = getServiceClient(); if (placeSc) await syncPostPlace(placeSc, postId); } // the place only this post had added goes with it

  res.status(204).send();
});

/* ============================================================================
 * POST /posts/:postId/like  — like a post (idempotent)
 * DELETE /posts/:postId/like — unlike a post (idempotent)
 * ============================================================================
 */
function isValidUuid(s: string) {
  return /^[0-9a-f-]{36}$/i.test(s);
}

/** Returns true if the caller may engage with a post; sends 403 and returns false otherwise. A restored record of an ended trip counts only where `place` says so: somebody reads what is under their own post, or takes back what they did. */
async function checkEngagePermission(
  res: any,
  post: { visibility: string; trip_id: string | null; author_id?: string; post_status?: string | null },
  userId: string,
  userClient: any, place: "current" | "or_record" = "current",
): Promise<boolean> { if (post.author_id !== userId && !isPostPublished(post)) { sendError(res, "not_found", "Post not found"); return false; } // GET's rule: only its author has a post that is not out. A route that takes something of one's own back does not read post_status, so that stays possible
  if (post.author_id === userId && place === "or_record") return true; // what is under one's own post stays readable, whoever else may open it
  if (post.visibility === "private") {
    sendError(res, "forbidden", "Cannot engage with a private post"); return false;
  }
  if (post.visibility === "trip_only") {
    if (!post.trip_id || !(await (place === "current" ? isLiveTripMember : isAcceptedTripMember)(userClient, post.trip_id, userId))) {
      sendError(res, "forbidden", "Only accepted trip members can engage with this post"); return false;
    }
  }
  // Without an author the route takes something of one's own back. Everything else asks what the post's own page asks.
  return !post.author_id || opensAsThePost(res, post as AskedPost, userId);
}

// Compat wrapper — proxies to content_stamps until mobile clients are migrated.
// New code should use POST /stamps { entityType: 'post', entityId }.
router.post("/posts/:postId/like", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  const { data: post, error: postErr } = await sc
    .from("posts")
    .select("id, author_id, visibility, trip_id, post_status")
    .eq("id", postId)
    .eq("status", "active")
    .maybeSingle();
  if (postErr || !post) { sendError(res, "not_found", "Post not found"); return; }

  // Bidirectional block check — matches /stamps access control.
  const authorId: string = (post as any).author_id;
  if (authorId !== user.id) {
    const blocked = isExcluded(await readPairExclusion(sc, user.id, authorId), authorId); // census-telegraph T220: the shared pair read
    // `isExcluded` answers TRUE for an unreadable pair, so a returned error, a
    // thrown read and a non-list answer refuse exactly as a block does (a head
    // count that came back null with no error used to read as "no block").
    if (blocked) { sendError(res, "not_found", "Post not found"); return; }
  }

  const allowed = await checkEngagePermission(res, post as any, user.id, client);
  if (!allowed) return;

  const { stampCount } = await stampEntity(sc, user.id, "post", postId);
  void linkOutcomeSignal(sc, user.id, postId, "liked", "route:post_like");
  res.json({ likedByMe: true, likeCount: stampCount });
  void notifyPostLiked(sc, { actorId: user.id, postId, authorId }); // the author hears about it (socialActivityNotifier.ts)
});

// Compat wrapper — proxies to content_stamps until mobile clients are migrated.
// New code should use DELETE /stamps/post/:entityId.
router.delete("/posts/:postId/like", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }

  const { stampCount } = await unstampEntity(sc, user.id, "post", postId);
  res.json({ likedByMe: false, likeCount: stampCount });
});

/* ============================================================================
 * POST /posts/:postId/save   — save a post (idempotent, writes to post_saves)
 * DELETE /posts/:postId/save — unsave a post (idempotent)
 * ============================================================================
 */
router.post("/posts/:postId/save", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post, error: postErr } = await sc
    .from("posts").select("id, author_id, visibility, trip_id, post_status").eq("id", postId).eq("status", "active").maybeSingle();
  if (postErr) { sendError(res, "db_error", postErr.message); return; }
  if (!post) { sendError(res, "not_found", "Post not found"); return; }

  if (!(await checkEngagePermission(res, post as any, user.id, client))) return;

  const { error: upsertErr } = await sc
    .from("post_saves")
    .upsert({ post_id: postId, user_id: user.id }, { onConflict: "post_id,user_id", ignoreDuplicates: true });
  if (upsertErr) { sendError(res, "db_error", upsertErr.message); return; }

  // census-media §47 (defect 1): an exact recount; an unread count is answered null and named, and is never stamped over the cached save_count.
  const { count, failed } = await recountPostCounter(sc, postId, "save", req.log);

  res.status(200).json({ savedByMe: true, saveCount: count, ...failed.body() });
});

router.delete("/posts/:postId/save", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Allow unsave even if post is no longer accessible (idempotent removal)
  const { data: post } = await sc
    .from("posts").select("id, visibility, trip_id").eq("id", postId).maybeSingle();
  if (post && !(await checkEngagePermission(res, post as any, user.id, client, "or_record"))) return;

  const unfiled = await removeFromOwnCollections(sc, user.id, "post", postId); if (!unfiled.ok) { sendError(res, "db_error", unfiled.error); return; } const { error: delErr } = await sc // first out of any collection it was filed in (lib/collectionUnfile.ts); a failure there changes nothing
    .from("post_saves").delete().eq("post_id", postId).eq("user_id", user.id);
  if (delErr) { sendError(res, "db_error", delErr.message); return; }

  // census-media §47 (defect 1): as the save above — exact, or null and named; never `count ?? 0` stamped.
  const { count, failed } = await recountPostCounter(sc, postId, "save", req.log);

  res.status(200).json({ savedByMe: false, saveCount: count, ...failed.body() });
});

/* ============================================================================
 * GET /posts/:postId/savers — owner-only list of users who saved this post.
 * Privacy-filtered: users with allow_profile_discovery = false are omitted.
 * ============================================================================
 */
router.get("/posts/:postId/savers", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Verify caller is the post author.
  const { data: post, error: postReadErr } = await sc
    .from("posts")
    .select("author_id")
    .eq("id", postId)
    .maybeSingle();
  if (postReadErr) { req.log.error({ err: postReadErr }, "posts/:postId/savers: post read failed"); sendError(res, "db_error", postReadErr.message); return; } if (!post) { sendError(res, "not_found", "Post not found"); return; } // census-media §47: an unread post is not "Post not found"
  if ((post as any).author_id !== user.id) {
    sendError(res, "forbidden", "Only the post author can view savers");
    return;
  }

  const limit = Math.min(Number((req.query as any).limit ?? 50), 100);

  // Fetch savers, most-recent first, excluding the author themselves.
  const { data: saveRows, error: saveErr } = await sc
    .from("post_saves")
    .select("user_id, created_at")
    .eq("post_id", postId)
    .neq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(limit * 2); // over-fetch to absorb privacy filter
  if (saveErr) { sendError(res, "db_error", saveErr.message); return; }
  if (!saveRows || saveRows.length === 0) { res.json({ savers: [] }); return; }

  const saverIds = (saveRows as any[]).map((r) => r.user_id as string);

  // Parallel: profiles + privacy settings.
  const [profilesRes, privacyRes] = await Promise.all([
    sc.from("profiles").select("id, username, display_name, name, full_name, avatar_url, is_official").in("id", saverIds),
    sc.from("profile_privacy_settings").select("user_id, allow_profile_discovery, show_real_name").in("user_id", saverIds),
  ]);

  // Fail-closed: an UNREAD privacy table is not "everybody allows discovery".
  // `privacyRes.error` resolves (PostgREST does not throw), so an unchecked read
  // yielded an empty map and `!== false` then listed every opted-out saver.
  if (profilesRes.error) { req.log.error({ err: profilesRes.error }, "posts/:postId/savers: saver profiles read failed"); sendError(res, "degraded_unavailable", "Savers could not be read"); return; } if (privacyRes.error) { // census-media §47: unread profiles left every saver without a handle, so the filter below served "nobody saved this"
    req.log.error({ err: privacyRes.error }, "posts/:postId/savers: discovery-privacy lookup failed");
    sendError(res, "degraded_unavailable", "Privacy settings could not be read");
    return;
  }
  const profileMap = new Map(((profilesRes.data ?? []) as any[]).map((p) => [p.id as string, p]));
  // No row in profile_privacy_settings means allow_profile_discovery defaults to true.
  const privacyMap = new Map(((privacyRes.data ?? []) as any[]).map((p) => [p.user_id as string, p.allow_profile_discovery as boolean]));
  // Universal display-name rule: real names are OPT-IN (show_real_name defaults
  // to false), so a saver with no privacy row — or a failed lookup — shows
  // @handle only.
  const showNameSet = new Set(
    ((privacyRes.data ?? []) as any[])
      .filter((p) => p.show_real_name === true)
      .map((p) => p.user_id as string),
  );

  const savers = (saveRows as any[])
    .filter((r) => privacyMap.get(r.user_id as string) !== false)
    .slice(0, limit)
    .map((r) => {
      const p = profileMap.get(r.user_id as string);
      return {
        userId: r.user_id,
        handle: (p as any)?.username ?? null,
        name: presentedName(p as any, showNameSet.has(r.user_id as string)),
        avatarUrl: (p as any)?.avatar_url ?? null,
        isOfficial: (p as any)?.is_official ?? false,
        savedAt: r.created_at,
      };
    })
    .filter((s) => s.handle !== null);

  res.json({ savers });
});

/* ============================================================================
 * POST /posts/:postId/hide  — hide a post from the caller's feeds (idempotent)
 * ============================================================================
 */
router.post("/posts/:postId/hide", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Upsert to be idempotent — hiding the same post twice is fine.
  //
  // Routed through lib/postHide so this endpoint and the Media options sheet's
  // "Not interested"/"Hide" share ONE writer. Media used to post those two
  // gestures to /media/:id/report instead, which filed a moderation report and
  // hid nothing; when that was corrected the choice was a second copy of this
  // upsert or one function, and the conflict target is the idempotency contract,
  // so it is one function. See lib/postHide.ts.
  const hidden = await hidePostForViewer(sc, user.id, postId);
  if (!hidden.ok) { sendError(res, "db_error", hidden.message); return; }

  res.status(200).json({ hidden: true });
});

/* ============================================================================
 * GET /posts/:postId/comments  — list visible comments
 * POST /posts/:postId/comments — add a comment
 * DELETE /posts/:postId/comments/:commentId — soft-delete own comment
 * ============================================================================
 */
router.get("/posts/:postId/comments", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Verify post exists and caller has read access
  const { data: post, error: postReadErr } = await sc.from("posts").select("id, author_id, visibility, trip_id, post_status, deleted_at").eq("id", postId).eq("status", "active").maybeSingle();
  if (postReadErr) { sendError(res, "db_error", postReadErr.message); return; } if (!post) { sendError(res, "not_found", "Post not found"); return; }
  if (post.author_id !== user.id && isExcluded(await readPairExclusion(sc, user.id, post.author_id), post.author_id)) { sendError(res, "not_found", "Post not found"); return; } if (!(await checkPostCommentsReadPermission(res, post as any, user.id, client))) return;
  const isPostAuthor = (post as any).author_id === user.id;

  const { data: rows, error: listErr } = await sc
    .from("posts_comments")
    .select("id, post_id, user_id, body, created_at, updated_at, original_language")
    .eq("post_id", postId)
    .is("parent_comment_id", null)
    .is("deleted_at", null)
    .order("created_at", { ascending: true });
  if (listErr) { sendError(res, "db_error", listErr.message); return; }

  const commentRows: any[] = rows ?? [];
  const authorIds = [...new Set(commentRows.map((c) => c.user_id))];
  let profileMap: Record<string, any> = {};
  if (authorIds.length > 0) {
    const { data: profiles } = await sc.from("profiles").select("id, handle, name, avatar_url, verified").in("id", authorIds);
    for (const p of profiles ?? []) profileMap[p.id] = p;
  }

  const commentIds = commentRows.map((c) => c.id as string);

  const [commentSpansMap, commentLikeRows] = await Promise.all([
    enrichSpans(
      sc, 'comment',
      commentRows.map((c) => ({ id: c.id as string, content: (c.body ?? '') as string })),
      user.id,
    ),
    commentIds.length > 0
      ? sc.from("comment_likes").select("comment_id, user_id").in("comment_id", commentIds).then((r: any) => r.data ?? [])
      : Promise.resolve([]),
  ]);

  const likeCountMap: Record<string, number> = {};
  const likedByMeSet = new Set<string>();
  for (const row of commentLikeRows as any[]) {
    likeCountMap[row.comment_id] = (likeCountMap[row.comment_id] ?? 0) + 1;
    if (row.user_id === user.id) likedByMeSet.add(row.comment_id);
  }

  const comments = commentRows.map((c) => {
    const pr    = profileMap[c.user_id];
    const spans = commentSpansMap[c.id] ?? { tags: [], hashtagUsages: [] };
    return {
      id: c.id,
      body: c.body,
      createdAt: c.created_at,
      updatedAt: c.updated_at ?? null,
      canDelete: c.user_id === user.id || isPostAuthor,
      likeCount: likeCountMap[c.id] ?? 0,
      likedByMe: likedByMeSet.has(c.id),
      originalLanguage: (c.original_language as string | null) ?? null,
      tags: spans.tags,
      hashtagUsages: spans.hashtagUsages,
      author: pr
        ? { id: pr.id, handle: pr.handle, name: pr.name, avatarUrl: pr.avatar_url ?? null, verified: (pr.verified as boolean) ?? false }
        : { id: c.user_id, handle: "traveler", name: "Traveler", avatarUrl: null, verified: false },
    };
  });

  res.status(200).json({ ok: true, comments });
});

router.post("/posts/:postId/comments", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const rl = checkRateLimit("comment", user.id, 30, 60_000);
  if (!rl.allowed) {
    sendError(res, "rate_limited", `Too many comments — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s`);
    return;
  }

  const body = String(req.body?.body ?? "").trim();
  if (!body) { sendError(res, "invalid_payload", "Comment body is required"); return; }
  if (body.length > 1000) { sendError(res, "invalid_payload", "Comment must be 1000 characters or fewer"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post, error: postReadErr } = await sc.from("posts").select("id, author_id, visibility, trip_id, post_status, comments_setting, sharing_disabled").eq("id", postId).eq("status", "active").maybeSingle();
  if (postReadErr) { req.log.error({ err: postReadErr }, "comment create: post read failed"); sendError(res, "db_error", postReadErr.message); return; } if (!post) { sendError(res, "not_found", "Post not found"); return; } // census-media §47

  // Enforce comments_setting (fail-open if column not yet migrated)
  const commentsSetting = (post as any).comments_setting ?? "everyone";
  const callerId = user.id;
  const authorId = (post as any).author_id as string;

  // Block check: fail-closed count query (avoids maybeSingle multi-row error)
  if (callerId !== authorId) {
    const blocked = isExcluded(await readPairExclusion(sc, callerId, authorId), authorId); // census-telegraph T220: the shared pair read
    // TRUE for a block either way and for every failure — returned, thrown,
    // non-list (a null head count with no error used to read as "no block").
    if (blocked) { sendError(res, "blocked_user", "Cannot comment on this post"); return; }
  }
  if (!(await checkEngagePermission(res, post as any, user.id, client))) return;

  // Post owner can always comment on their own post
  if (callerId !== authorId && commentsSetting !== "everyone") {
    if (commentsSetting === "disabled") {
      sendError(res, "comments_disabled", "Comments are disabled on this post");
      return;
    }
    if (commentsSetting === "friends") {
      const { data: frRows, error: frErr } = await sc
        .from("friend_requests").select("id").eq("status", "accepted")
        .or(`and(requester_id.eq.${callerId},recipient_id.eq.${authorId}),and(requester_id.eq.${authorId},recipient_id.eq.${callerId})`)
        .limit(1); // census-media §47: NOT maybeSingle — friends accepted in BOTH directions are two rows, and PGRST116 refused them
      if (frErr) { sendError(res, "degraded_unavailable", "Could not check who may comment on this post. Please try again."); return; } if (!frRows?.length) { sendError(res, "comments_limited", "Only friends can comment on this post"); return; }
    }
    if (commentsSetting === "circle") {
      const { data: mem, error: memErr } = await sc
        .from("circle_memberships").select("other_id").eq("user_id", authorId).eq("other_id", callerId).maybeSingle();
      if (memErr) { sendError(res, "degraded_unavailable", "Could not check who may comment on this post. Please try again."); return; } if (!mem) { sendError(res, "comments_limited", "Only circle members can comment on this post"); return; } // §47
    }
    if (commentsSetting === "trip_crew") {
      const tripId = (post as any).trip_id as string | null;
      if (!tripId || !(await isLiveTripMember(client, tripId, callerId))) {
        sendError(res, "comments_limited", "Only trip crew can comment on this post");
        return;
      }
    }
    if (commentsSetting === "verified") {
      const { data: profile, error: verifiedErr } = await sc.from("profiles").select("verified").eq("id", callerId).maybeSingle();
      if (verifiedErr) { sendError(res, "degraded_unavailable", "Could not check who may comment on this post. Please try again."); return; } if (!(profile as any)?.verified) { sendError(res, "comments_limited", "Only verified accounts can comment on this post"); return; } // §47
    }
  }

  const { data: comment, error: insertErr, repeated } = await storeComment(sc,
    { post_id: postId, user_id: user.id, body },
    req.get("Idempotency-Key"),
  );

  if (insertErr) { sendError(res, "db_error", insertErr.message); return; } if (!comment) { sendError(res, "not_found", "Comment not found"); return; } // it was stored before, and deleted since

  // Accurate count + sync — census-media §47: exact, and an unread count is answered null and named,
  // never stamped over the cached comment_count.
  const { count, failed: commentCountFailed } = await recountPostCounter(sc, postId, "comment", req.log);
  //

  // Fetch author profile for response
  const { data: profile } = await sc.from("profiles").select("id, handle, name, avatar_url").eq("id", user.id).single();

  // Write-time tagging for comments: enforce permissions, write rows, dispatch notifications.
  {
    const sc = getServiceClient();
    if (sc && !repeated && body.trim().length > 0) {
      try {
        const taggedIds = await processTagging({
          db: sc,
          authorId: user.id,
          sourceType: 'comment',
          sourceId: (comment as any).id,
          content: body,
          logger: req.log,
        });
        if (taggedIds.length > 0) {
          const { data: taggerProfile } = await sc.from('profiles').select('handle').eq('id', user.id).single();
          const taggerHandle = (taggerProfile as any)?.handle ?? 'someone';
          const notifSvc    = new NotificationService(sc);
          const notifRouter  = new NotificationRouter(sc);
          await Promise.allSettled(
            taggedIds.map(async (taggedId) => {
              const row = await notifSvc.create({
                userId: taggedId,
                eventType: 'pulse.user_tagged',
                actorId: user.id,
                sourceType: 'comment',
                sourceId: (comment as any).id,
                params: { taggerHandle, postId, context: `@${taggerHandle} mentioned you in a comment.` },
              });
              if (row) await notifRouter.route(row);
            }),
          );
        }
      } catch (err) {
        req.log.warn({ err }, 'comment tagging side-effect failed (non-fatal)');
      }
    }
  }

  res.status(201).json({
    ok: true,
    comment: {
      id: (comment as any).id,
      body: (comment as any).body,
      createdAt: (comment as any).created_at,
      updatedAt: null,
      canDelete: true,
      author: profile
        ? { id: profile.id, handle: profile.handle, name: profile.name, avatarUrl: profile.avatar_url ?? null }
        : { id: user.id, handle: "traveler", name: "Traveler", avatarUrl: null },
    },
    commentCount: count, ...commentCountFailed.body(),
  });

  // The post's author hears about the comment (after any @mention of them above,
  // which the dedup makes the one notification for that comment).
  if (!repeated) void notifyPostCommented(sc, { actorId: user.id, postId, authorId, commentId: (comment as any).id, body });

  // Language detection for comment — fire-and-forget.
  if (body.trim()) {
    const _sc = getServiceClient();
    if (_sc) {
      detectAndStoreLanguage(_sc, 'comment', (comment as any).id, body, req.log).catch(() => {});
    }
  }
});

router.patch("/posts/:postId/comments/:commentId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { postId, commentId } = req.params;
  if (!isValidUuid(postId) || !isValidUuid(commentId)) {
    sendError(res, "invalid_payload", "Invalid id"); return;
  }

  const body = String(req.body?.body ?? "").trim();
  if (!body) { sendError(res, "invalid_payload", "Comment body is required"); return; }
  if (body.length > 1000) { sendError(res, "invalid_payload", "Comment must be 1000 characters or fewer"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Author-only: fetch the comment and verify ownership.
  const { data: existing } = await sc
    .from("posts_comments").select("id, user_id, body")
    .eq("id", commentId).eq("post_id", postId).is("deleted_at", null).maybeSingle();
  if (!existing) { sendError(res, "not_found", "Comment not found"); return; }
  if ((existing as any).user_id !== user.id) {
    sendError(res, "forbidden", "Cannot edit someone else's comment"); return;
  }

  const { data: updated, error: updateErr } = await sc
    .from("posts_comments")
    .update({ body, updated_at: new Date().toISOString() })
    .eq("id", commentId).is("deleted_at", null) // it may have been deleted since it was read
    .select("id, post_id, user_id, body, created_at, updated_at")
    .maybeSingle();
  if (updateErr) { sendError(res, "db_error", updateErr.message); return; } if (!updated) { sendError(res, "not_found", "Comment not found"); return; }

  res.status(200).json({ ok: true, comment: updated });

  // Invalidate stale translation cache and re-detect language — fire-and-forget.
  void invalidateContentTranslations(sc, 'comment', commentId);
  if (body.trim()) {
    detectAndStoreLanguage(sc, 'comment', commentId, body, req.log).catch(() => {});
  }
});

router.delete("/posts/:postId/comments/:commentId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId, commentId } = req.params;
  if (!isValidUuid(postId) || !isValidUuid(commentId)) {
    sendError(res, "invalid_payload", "Invalid id"); return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: existing, error: existingErr } = await sc
    .from("posts_comments").select("id, user_id, deleted_at") // a deleted one too: whoever may delete it asks again, and it is gone
    .eq("id", commentId).eq("post_id", postId).maybeSingle();
  if (existingErr) { req.log.error({ err: existingErr }, "comment delete: comment read failed"); sendError(res, "db_error", existingErr.message); return; } if (!existing) { sendError(res, "not_found", "Comment not found"); return; } // census-media §47: an unread comment is not "not found"

  // Allow: comment author OR post owner
  if ((existing as any).user_id !== user.id) {
    const { data: postRow, error: postRowErr } = await sc.from("posts").select("author_id").eq("id", postId).maybeSingle(); if (postRowErr) { req.log.error({ err: postRowErr }, "comment delete: post read failed"); sendError(res, "db_error", postRowErr.message); return; } // §47: an unread post is not "forbidden"
    if (!postRow || (postRow as any).author_id !== user.id) {
      if ((existing as any).deleted_at) sendError(res, "not_found", "Comment not found"); else sendError(res, "forbidden", "Cannot delete someone else's comment"); return;
    }
  }

  const { error: softDeleteErr } = await sc.from("posts_comments").update({ deleted_at: new Date().toISOString() }).eq("id", commentId).is("deleted_at", null); if (softDeleteErr) { req.log.error({ err: softDeleteErr }, "comment delete: soft-delete refused"); sendError(res, "db_error", softDeleteErr.message); return; } // census-media §47: a refused delete is never ok:true

  // census-media §47: an exact recount; an unread count is answered null and named, and is never stamped over
  // the cached comment_count.
  const { count, failed } = await recountPostCounter(sc, postId, "comment", req.log);

  res.status(200).json({ ok: true, commentCount: count, ...failed.body() });
});

/* ============================================================================
 * GET  /posts/:postId/reactions  — list emoji reactions + caller's reaction
 * POST /posts/:postId/reactions  — upsert emoji reaction (idempotent)
 * DELETE /posts/:postId/reactions — remove caller's reaction
 * ============================================================================
 */
const VALID_REACTION_EMOJIS = new Set(["❤️", "😂", "😮", "😢", "😡", "👍", "🔥", "✈️"]);

router.get("/posts/:postId/reactions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post } = await sc.from("posts").select("id, author_id, visibility, trip_id, post_status").eq("id", postId).eq("status", "active").maybeSingle();
  if (!post) { sendError(res, "not_found", "Post not found"); return; }
  if (!(await checkEngagePermission(res, post as any, user.id, client, post.author_id === user.id ? "or_record" : "current"))) return;

  const { data: rows, error } = await sc
    .from("post_reactions").select("emoji, user_id").eq("post_id", postId);

  if (error) {
    req.log.error({ err: error }, "reactions fetch failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const counts: Record<string, number> = {};
  let myReaction: string | null = null;
  for (const r of (rows ?? []) as any[]) {
    counts[r.emoji] = (counts[r.emoji] ?? 0) + 1;
    if (r.user_id === user.id) myReaction = r.emoji;
  }

  res.status(200).json({
    reactions: Object.entries(counts).map(([emoji, count]) => ({ emoji, count })),
    myReaction,
    total: (rows ?? []).length,
  });
});

router.post("/posts/:postId/reactions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const rl = checkRateLimit("reaction", user.id, 60, 60_000);
  if (!rl.allowed) {
    sendError(res, "rate_limited", `Too many reactions — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s`);
    return;
  }

  const emoji = String(req.body?.emoji ?? "").trim();
  if (!emoji || !VALID_REACTION_EMOJIS.has(emoji)) {
    sendError(res, "invalid_payload", "Invalid or unsupported emoji");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post } = await sc
    .from("posts").select("id, author_id, visibility, trip_id, post_status").eq("id", postId).eq("status", "active").maybeSingle();
  if (!post) { sendError(res, "not_found", "Post not found"); return; }
  if (!(await checkEngagePermission(res, post as any, user.id, client))) return;

  const { error } = await sc
    .from("post_reactions")
    .upsert({ post_id: postId, user_id: user.id, emoji }, { onConflict: "post_id,user_id" });

  if (error) {
    req.log.error({ err: error }, "reaction upsert failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const { data: rows } = await sc.from("post_reactions").select("emoji, user_id").eq("post_id", postId);
  const counts: Record<string, number> = {};
  for (const r of (rows ?? []) as any[]) counts[r.emoji] = (counts[r.emoji] ?? 0) + 1;

  res.status(200).json({
    ok: true,
    myReaction: emoji,
    reactions: Object.entries(counts).map(([e, c]) => ({ emoji: e, count: c })),
  });
});

router.delete("/posts/:postId/reactions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post } = await sc.from("posts").select("id, visibility, trip_id").eq("id", postId).eq("status", "active").maybeSingle();
  if (!post) { sendError(res, "not_found", "Post not found"); return; }
  if (!(await checkEngagePermission(res, post as any, user.id, client, "or_record"))) return;

  { const { error: refused } = await sc.from("post_reactions").delete().eq("post_id", postId).eq("user_id", user.id); if (refused) { sendError(res, "db_error", refused.message); return; } }

  const { data: rows } = await sc.from("post_reactions").select("emoji, user_id").eq("post_id", postId);
  const counts: Record<string, number> = {};
  for (const r of (rows ?? []) as any[]) counts[r.emoji] = (counts[r.emoji] ?? 0) + 1;

  res.status(200).json({
    ok: true,
    myReaction: null,
    reactions: Object.entries(counts).map(([e, c]) => ({ emoji: e, count: c })),
  });
});

/* ============================================================================
 * PATCH /posts/:postId/settings  — owner controls
 * ============================================================================
 */
const postSettingsSchema = z.object({
  commentsSetting: z.enum(["everyone", "friends", "circle", "trip_crew", "verified", "disabled"]).optional(),
  likesHidden: z.boolean().optional(),
  sharingDisabled: z.boolean().optional(),
  repostingDisabled: z.boolean().optional(),
});

router.patch("/posts/:postId/settings", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const parsed = postSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues.map((i) => i.message).join("; "));
    return;
  }
  if (Object.keys(parsed.data).length === 0) {
    sendError(res, "invalid_payload", "At least one setting must be provided");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: existing } = await sc
    .from("posts").select("id, author_id").eq("id", postId).eq("status", "active").maybeSingle();
  if (!existing) { sendError(res, "not_found", "Post not found"); return; }
  if ((existing as any).author_id !== user.id) {
    sendError(res, "forbidden", "Only the post owner can change settings"); return;
  }

  const patch: Record<string, unknown> = {};
  if (parsed.data.commentsSetting !== undefined) patch.comments_setting = parsed.data.commentsSetting;
  if (parsed.data.likesHidden !== undefined) patch.likes_hidden = parsed.data.likesHidden;
  if (parsed.data.sharingDisabled !== undefined) patch.sharing_disabled = parsed.data.sharingDisabled;
  if (parsed.data.repostingDisabled !== undefined) patch.reposting_disabled = parsed.data.repostingDisabled;

  const { error } = await sc.from("posts").update(patch).eq("id", postId);
  if (error) {
    req.log.error({ err: error }, "post settings update failed");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(200).json({ ok: true, ...parsed.data });
});

/* ============================================================================
 * POST /posts/:postId/archive  — soft-archive (owner only)
 * ============================================================================
 */
router.post("/posts/:postId/archive", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: existing } = await sc
    .from("posts").select("id, author_id, status").eq("id", postId).maybeSingle();
  if (!existing || (existing as any).status === "deleted") { sendError(res, "not_found", "Post not found"); return; }
  if ((existing as any).author_id !== user.id) {
    sendError(res, "forbidden", "Only the post owner can archive this post"); return;
  }

  const { error } = await sc.from("posts")
    .update({ status: "hidden", updated_by: user.id }).eq("id", postId).neq("status", "deleted");
  if (error) {
    req.log.error({ err: error }, "post archive failed");
    sendError(res, "db_error", error.message);
    return;
  }
  await syncPostPlace(sc, postId); // the place only this post had added goes with it
  res.status(200).json({ ok: true, archived: true });
});

/* ============================================================================
 * POST /posts/:postId/share  — record a share action; enforces sharing_disabled
 * ============================================================================
 */
const VALID_SHARE_TARGETS = new Set(["dm", "group_chat", "trip_crew", "circle", "external", "copy_link"]);

router.post("/posts/:postId/share", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const target = String(req.body?.target ?? "").trim();
  if (!VALID_SHARE_TARGETS.has(target)) {
    sendError(res, "invalid_payload", "Invalid share target"); return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post, error: readError } = await sc
    .from("posts").select(POST_SHARE_FIELDS).eq("id", postId).eq("status", "active").maybeSingle();
  if (readError) { sendError(res, "degraded_unavailable", "Could not check sharing. Please try again."); return; }
  if (!post || !post.author_id || !isPostPublished(post) ||
    (post.author_id !== user.id && isExcluded(await readPairExclusion(sc, user.id, post.author_id), post.author_id))) {
    sendError(res, "not_found", "Post not found"); return;
  }
  // The same live author, membership and follower checks as the comments
  // reader. A prior share sheet may have opened before access was withdrawn.
  if (!(await checkPostCommentsReadPermission(res, post, user.id, client, "current"))) return;
  if (!postSharePolicy(post, post.author_id === user.id, true).canShare) {
    sendError(res, "sharing_disabled", "Sharing is disabled for this post"); return;
  }

  const rl = checkRateLimit("share", user.id, 10, 60_000);
  if (!rl.allowed) {
    sendError(res, "rate_limited", `Too many share actions — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s`);
    return;
  }

  const { error: shareErr } = await sc
    .from("post_shares")
    .upsert({ post_id: postId, user_id: user.id, target }, { onConflict: "post_id,user_id,target", ignoreDuplicates: true });
  if (shareErr) {
    req.log.error({ err: shareErr }, "post share record failed");
    sendError(res, "db_error", shareErr.message);
    return;
  }

  res.status(200).json({ ok: true, target });
});

/* ============================================================================
 * POST /posts/:postId/comments/:commentId/like  — like a comment (idempotent)
 * DELETE /posts/:postId/comments/:commentId/like — unlike a comment
 * ============================================================================
 */
router.post("/posts/:postId/comments/:commentId/like", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId, commentId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }
  if (!isValidUuid(commentId)) { sendError(res, "invalid_payload", "Invalid comment id"); return; }

  const rl = checkRateLimit("comment_like", user.id, 60, 60_000);
  if (!rl.allowed) {
    sendError(res, "rate_limited", `Too many likes — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s`);
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post } = await sc.from("posts").select("id, author_id, visibility, trip_id, post_status").eq("id", postId).eq("status", "active").maybeSingle();
  if (!post) { sendError(res, "not_found", "Post not found"); return; }
  if (!(await checkEngagePermission(res, post as any, user.id, client))) return;

  const { data: comment } = await sc
    .from("posts_comments").select("id, post_id").eq("id", commentId).is("deleted_at", null).maybeSingle();
  if (!comment) { sendError(res, "not_found", "Comment not found"); return; }
  if ((comment as any).post_id !== postId) { sendError(res, "not_found", "Comment not found"); return; }

  const { error } = await sc
    .from("comment_likes")
    .upsert({ comment_id: commentId, user_id: user.id }, { onConflict: "comment_id,user_id", ignoreDuplicates: true });

  if (error) {
    req.log.error({ err: error }, "comment like failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const { count } = await sc
    .from("comment_likes").select("id", { count: "exact", head: true }).eq("comment_id", commentId);

  res.status(200).json({ ok: true, likedByMe: true, likeCount: count ?? 0 });
});

router.delete("/posts/:postId/comments/:commentId/like", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId, commentId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }
  if (!isValidUuid(commentId)) { sendError(res, "invalid_payload", "Invalid comment id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post } = await sc.from("posts").select("id, visibility, trip_id").eq("id", postId).eq("status", "active").maybeSingle();
  if (!post) { sendError(res, "not_found", "Post not found"); return; }
  if (!(await checkEngagePermission(res, post as any, user.id, client, "or_record"))) return;

  const { data: comment } = await sc
    .from("posts_comments").select("id, post_id").eq("id", commentId).is("deleted_at", null).maybeSingle();
  if (!comment) { sendError(res, "not_found", "Comment not found"); return; }
  if ((comment as any).post_id !== postId) { sendError(res, "not_found", "Comment not found"); return; }

  { const { error: refused } = await sc.from("comment_likes").delete().eq("comment_id", commentId).eq("user_id", user.id); if (refused) { sendError(res, "db_error", refused.message); return; } }

  const { count } = await sc
    .from("comment_likes").select("id", { count: "exact", head: true }).eq("comment_id", commentId);

  res.status(200).json({ ok: true, likedByMe: false, likeCount: count ?? 0 });
});

/* ============================================================================
 * GET /posts/:postId/edit-history — owner-only list of past content edits
 * ============================================================================
 */
router.get("/posts/:postId/edit-history", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { postId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post } = await sc.from("posts").select("id, author_id").eq("id", postId).maybeSingle();
  if (!post) { sendError(res, "not_found", "Post not found"); return; }
  if ((post as any).author_id !== user.id) {
    sendError(res, "forbidden", "Only the post author can view edit history");
    return;
  }

  const { data: edits, error } = await sc
    .from("post_edits")
    .select("id, old_content, new_content, edited_at")
    .eq("post_id", postId)
    .order("edited_at", { ascending: false });

  if (error) { sendError(res, "db_error", error.message); return; }

  res.status(200).json({
    ok: true,
    edits: (edits ?? []).map((e: any) => ({
      id: e.id,
      oldContent: e.old_content ?? null,
      newContent: e.new_content ?? null,
      editedAt: e.edited_at,
    })),
  });
});

/* ============================================================================
 * GET  /posts/:postId/comments/:commentId/replies — list one-level replies
 * POST /posts/:postId/comments/:commentId/replies — add a reply
 * ============================================================================
 */
router.get("/posts/:postId/comments/:commentId/replies", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId, commentId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }
  if (!isValidUuid(commentId)) { sendError(res, "invalid_payload", "Invalid comment id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post } = await sc.from("posts").select("id, author_id, visibility, trip_id, post_status").eq("id", postId).eq("status", "active").maybeSingle();
  if (!post) { sendError(res, "not_found", "Post not found"); return; }
  if (!(await checkEngagePermission(res, post as any, user.id, client, post.author_id === user.id ? "or_record" : "current"))) return;

  const { data: parent } = await sc.from("posts_comments").select("id, post_id").eq("id", commentId).is("deleted_at", null).maybeSingle();
  if (!parent || (parent as any).post_id !== postId) { sendError(res, "not_found", "Comment not found"); return; }

  const isPostAuthor = (post as any).author_id === user.id;

  const { data: rows, error } = await sc
    .from("posts_comments")
    .select("id, post_id, user_id, body, created_at, updated_at, parent_comment_id")
    .eq("parent_comment_id", commentId)
    .is("deleted_at", null)
    .order("created_at", { ascending: true });
  if (error) { sendError(res, "db_error", error.message); return; }

  const replyRows: any[] = rows ?? [];
  const authorIds = [...new Set(replyRows.map((r) => r.user_id))];
  let profileMap: Record<string, any> = {};
  if (authorIds.length > 0) {
    const { data: profiles } = await sc.from("profiles").select("id, handle, name, avatar_url, verified").in("id", authorIds);
    for (const p of profiles ?? []) profileMap[p.id] = p;
  }

  const replyIds = replyRows.map((r) => r.id as string);
  const [replySpansMap, likeRows] = await Promise.all([
    enrichSpans(
      sc, 'comment',
      replyRows.map((r) => ({ id: r.id as string, content: (r.body ?? '') as string })),
      user.id,
    ),
    replyIds.length > 0
      ? sc.from("comment_likes").select("comment_id, user_id").in("comment_id", replyIds).then((r: any) => r.data ?? [])
      : Promise.resolve([]),
  ]);

  const likeCountMap: Record<string, number> = {};
  const likedByMeSet = new Set<string>();
  for (const row of likeRows as any[]) {
    likeCountMap[row.comment_id] = (likeCountMap[row.comment_id] ?? 0) + 1;
    if (row.user_id === user.id) likedByMeSet.add(row.comment_id);
  }

  const replies = replyRows.map((r) => {
    const pr    = profileMap[r.user_id];
    const spans = replySpansMap[r.id] ?? { tags: [], hashtagUsages: [] };
    return {
      id: r.id,
      body: r.body,
      parentCommentId: r.parent_comment_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at ?? null,
      canDelete: r.user_id === user.id || isPostAuthor,
      likeCount: likeCountMap[r.id] ?? 0,
      likedByMe: likedByMeSet.has(r.id),
      tags: spans.tags,
      hashtagUsages: spans.hashtagUsages,
      author: pr
        ? { id: pr.id, handle: pr.handle, name: pr.name, avatarUrl: pr.avatar_url ?? null, verified: (pr.verified as boolean) ?? false }
        : { id: r.user_id, handle: "traveler", name: "Traveler", avatarUrl: null, verified: false },
    };
  });

  res.status(200).json({ ok: true, replies });
});

router.post("/posts/:postId/comments/:commentId/replies", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const { postId, commentId } = req.params;
  if (!isValidUuid(postId)) { sendError(res, "invalid_payload", "Invalid post id"); return; }
  if (!isValidUuid(commentId)) { sendError(res, "invalid_payload", "Invalid comment id"); return; }

  const rl = checkRateLimit("comment", user.id, 30, 60_000);
  if (!rl.allowed) {
    sendError(res, "rate_limited", `Too many comments — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s`);
    return;
  }

  const body = String(req.body?.body ?? "").trim();
  if (!body) { sendError(res, "invalid_payload", "Reply body is required"); return; }
  if (body.length > 1000) { sendError(res, "invalid_payload", "Reply must be 1000 characters or fewer"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post, error: postReadErr } = await sc.from("posts").select("id, author_id, visibility, trip_id, post_status, comments_setting").eq("id", postId).eq("status", "active").maybeSingle();
  if (postReadErr) { req.log.error({ err: postReadErr }, "reply create: post read failed"); sendError(res, "db_error", postReadErr.message); return; } if (!post) { sendError(res, "not_found", "Post not found"); return; } // census-media §47
  const callerId = user.id;
  const authorId = (post as any).author_id as string;

  // Block check: fail-closed count query (avoids maybeSingle multi-row error)
  if (callerId !== authorId) {
    const blocked = isExcluded(await readPairExclusion(sc, callerId, authorId), authorId); // census-telegraph T220: the shared pair read
    // TRUE for a block either way and for every failure — returned, thrown,
    // non-list (a null head count with no error used to read as "no block").
    if (blocked) { sendError(res, "blocked_user", "Cannot comment on this post"); return; }
  }
  if (!(await checkEngagePermission(res, post as any, user.id, client))) return;

  // Verify parent comment belongs to the post and is a root comment (one-level depth guard).
  // supabase-js RESOLVES on a DB error, so an unbound `error` collapsed "this
  // comment was deleted" and "posts_comments could not be read" into the same
  // 404: the reply is correctly refused either way, but the author is told
  // their parent comment is gone — so they stop retrying a reply that a retry
  // would have delivered. Report the outage as an outage.
  const { data: parent, error: parentErr } = await sc.from("posts_comments").select("id, post_id, parent_comment_id").eq("id", commentId).is("deleted_at", null).maybeSingle();
  if (parentErr) { req.log.error({ err: parentErr, commentId }, "reply parent-comment lookup failed"); sendError(res, "db_error", parentErr.message); return; }
  if (!parent || (parent as any).post_id !== postId) { sendError(res, "not_found", "Comment not found"); return; }
  if ((parent as any).parent_comment_id !== null) { sendError(res, "invalid_payload", "Cannot reply to a reply — only one level of nesting is supported"); return; }

  // Enforce comments_setting (same rules as top-level comments)
  const commentsSetting = (post as any).comments_setting ?? "everyone";

  if (callerId !== authorId && commentsSetting !== "everyone") {
    if (commentsSetting === "disabled") { sendError(res, "comments_disabled", "Comments are disabled on this post"); return; }
    if (commentsSetting === "friends") {
      const { data: frRows, error: frErr } = await sc.from("friend_requests").select("id").eq("status", "accepted")
        .or(`and(requester_id.eq.${callerId},recipient_id.eq.${authorId}),and(requester_id.eq.${authorId},recipient_id.eq.${callerId})`)
        .limit(1); // census-media §47: NOT maybeSingle (two accepted rows for one friendship resolved PGRST116)
      if (frErr) { sendError(res, "degraded_unavailable", "Could not check who may comment on this post. Please try again."); return; } if (!frRows?.length) { sendError(res, "comments_limited", "Only friends can comment on this post"); return; }
    }
    if (commentsSetting === "circle") {
      const { data: mem, error: memErr } = await sc.from("circle_memberships").select("other_id").eq("user_id", authorId).eq("other_id", callerId).maybeSingle();
      if (memErr) { sendError(res, "degraded_unavailable", "Could not check who may comment on this post. Please try again."); return; } if (!mem) { sendError(res, "comments_limited", "Only circle members can comment on this post"); return; } // §47
    }
    if (commentsSetting === "trip_crew") {
      const tripId = (post as any).trip_id as string | null;
      if (!tripId || !(await isLiveTripMember(client, tripId, callerId))) { sendError(res, "comments_limited", "Only trip crew can comment on this post"); return; }
    }
    if (commentsSetting === "verified") {
      const { data: profile, error: verifiedErr } = await sc.from("profiles").select("verified").eq("id", callerId).maybeSingle();
      if (verifiedErr) { sendError(res, "degraded_unavailable", "Could not check who may comment on this post. Please try again."); return; } if (!(profile as any)?.verified) { sendError(res, "comments_limited", "Only verified accounts can comment on this post"); return; } // §47
    }
  }

  const { data: reply, error: insertErr, repeated } = await storeComment(sc,
    { post_id: postId, user_id: user.id, body, parent_comment_id: commentId },
    req.get("Idempotency-Key"),
  );

  if (insertErr) { sendError(res, "db_error", insertErr.message); return; } if (!reply) { sendError(res, "not_found", "Comment not found"); return; } // it was stored before, and deleted since

  const { data: profile } = await sc.from("profiles").select("id, handle, name, avatar_url").eq("id", user.id).single();

  // Write-time tagging for replies — same as top-level comments
  {
    const scTagging = getServiceClient();
    const replyBody = (reply as any).body as string;
    if (scTagging && !repeated && replyBody.trim().length > 0) {
      try {
        const taggedIds = await processTagging({
          db: scTagging,
          authorId: user.id,
          sourceType: 'comment',
          sourceId: (reply as any).id,
          content: replyBody,
          logger: req.log,
        });
        if (taggedIds.length > 0) {
          const { data: taggerProfile } = await scTagging.from('profiles').select('handle').eq('id', user.id).single();
          const taggerHandle = (taggerProfile as any)?.handle ?? 'someone';
          const notifSvc   = new NotificationService(scTagging);
          const notifRouter = new NotificationRouter(scTagging);
          await Promise.allSettled(
            taggedIds.map(async (taggedId) => {
              const row = await notifSvc.create({
                userId: taggedId,
                eventType: 'pulse.user_tagged',
                actorId: user.id,
                sourceType: 'comment',
                sourceId: (reply as any).id,
                params: { taggerHandle, postId, context: `@${taggerHandle} mentioned you in a reply.` },
              });
              if (row) await notifRouter.route(row);
            }),
          );
        }
      } catch (err) {
        req.log.warn({ err }, 'reply tagging side-effect failed (non-fatal)');
      }
    }
  }

  // Build enriched spans for response (so the client sees real tags/hashtagUsages immediately)
  const replySpans = await enrichSpans(
    sc, 'comment',
    [{ id: (reply as any).id, content: (reply as any).body }],
    user.id,
  ).catch(() => ({} as Record<string, any>));
  const spans = replySpans[(reply as any).id] ?? { tags: [], hashtagUsages: [] };

  // Language detection for reply body — fire-and-forget.
  const replyBodyTrimmed = (reply as any).body as string;
  if (replyBodyTrimmed.trim()) {
    detectAndStoreLanguage(sc, 'comment', (reply as any).id, replyBodyTrimmed, req.log).catch(() => {});
  }

  res.status(201).json({
    ok: true,
    reply: {
      id: (reply as any).id,
      body: (reply as any).body,
      parentCommentId: (reply as any).parent_comment_id,
      createdAt: (reply as any).created_at,
      updatedAt: null,
      canDelete: true,
      likeCount: 0,
      likedByMe: false,
      tags: spans.tags,
      hashtagUsages: spans.hashtagUsages,
      author: profile
        ? { id: profile.id, handle: profile.handle, name: profile.name, avatarUrl: profile.avatar_url ?? null }
        : { id: user.id, handle: "traveler", name: "Traveler", avatarUrl: null },
    },
  });

  // The parent comment's author, and the post's author when that is someone
  // else, hear about the reply (socialActivityNotifier.ts).
  if (!repeated) void notifyCommentReplied(sc, { actorId: user.id, postId, postAuthorId: authorId, parentCommentId: commentId, replyId: (reply as any).id, body });
});

/* ===========================================================================
 * POST /posts/:id/wrong-place  — report a bad canonical place attachment
 * ===========================================================================
 * Any authenticated user (except the post author) can report that the
 * canonical place attached to a post is incorrect.  One pending report per
 * (post, reporter) is enforced by the unique index in the migration.
 */
router.post("/posts/:id/wrong-place", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const postId = req.params["id"];
  if (!postId) {
    sendError(res, "invalid_payload", "Post ID is required");
    return;
  }

  const reasonSchema = z.object({
    reason: z.string().max(500).optional(),
  });
  const parsed = reasonSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const { reason } = parsed.data;

  // Verify post exists and has a canonical place set
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: post, error: postErr } = await sc
    .from("posts")
    .select("id, author_id, canonical_place_id")
    .eq("id", postId)
    .eq("status", "active")
    .maybeSingle();

  if (postErr || !post) {
    sendError(res, "not_found", "Post not found");
    return;
  }

  // Authors cannot report their own posts
  if ((post as any).author_id === user.id) {
    res.status(403).json({ error: "forbidden", message: "You cannot report your own post" });
    return;
  }

  const { error: insertErr } = await sc
    .from("place_mismatch_reports")
    .insert({
      post_id:           postId,
      reporter_id:       user.id,
      reported_place_id: (post as any).canonical_place_id ?? null,
      reason:            reason ?? null,
      status:            "pending",
    });

  if (insertErr) {
    // Unique constraint violation → already reported
    if (insertErr.code === "23505") {
      res.status(409).json({ error: "already_reported", message: "You have already reported this place" });
      return;
    }
    postsLogger.error({ err: insertErr, postId }, "place_mismatch_reports insert failed");
    sendError(res, "db_error", insertErr.message);
    return;
  }

  res.status(201).json({ ok: true });
});

export default router;

// §37 (census-media §22): the canonical row's duration_ms is the probed one. Imported at the
// TAIL so no line above moves (census-wall cites this file by line); ESM hoists imports.


// Imported at the TAIL so no cited line above moves (census-media §28.7); ESM hoists imports.
import { collectBody } from "./postcardMediaTransport.js";
import { MEDIA_SIZE_LIMITS } from "../lib/mediaPipeline.js";

// census-media §28.10: the kill switch, the per-user upload budget and the declared type are
// decided BEFORE the body is read, so a refused upload costs the server none of its bytes. It
// runs once; the handler reads the stored result instead of charging the budget a second time.
async function admitUploadBeforeBody(req: any, res: any, userId: string): Promise<boolean> {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Storage not configured"); return false; }
  const guard = await guardUploadRequest(sc, userId);
  if (!guard.ok) {
    if (guard.failure.code === "rate_limited") {
      res.setHeader("Retry-After", Math.ceil(guard.failure.retryAfterMs / 1000).toString());
    }
    sendError(res, guard.failure.code, guard.failure.message);
    return false;
  }
  const declaredMime = String(req.headers["content-type"] ?? "").split(";")[0].trim();
  if (!ALLOWED_MEDIA_MIME[declaredMime]) {
    sendError(res, "invalid_payload", `Unsupported media type: ${declaredMime}`);
    return false;
  }
  req.uploadGuard = guard;
  return true;
}

// census-media §37: the moderation, vision, transcode and caption stages after a /media/upload.
// Every stage is behind its own flag, seeded FALSE (3355–3358). Imported at the TAIL so no cited
// line above moves; ESM hoists imports.
import { runMediaVendorIngest, canonicalModerationAtBirth } from "../lib/media/vendors/mediaVendorStages.js";
// Imported at the TAIL so no cited line above moves; ESM hoists it (census-media §36, MD262).
import { neighborhoodOnlyModePermitted, NEIGHBORHOOD_ONLY_DISABLED_MESSAGE } from "../lib/media/neighborhoodOnlyMode.js";
// census-media §36 (MD82–MD85): tail import, ESM hoists it.
import { decidePerspectiveVantageWrite } from "../lib/media/perspectiveVantage.js"; import { postMediaModerationHold, POST_MEDIA_HELD_MESSAGE, POST_MEDIA_UNREADABLE_MESSAGE } from "../lib/media/postMediaModerationHold.js"; import { withholdReleaseTiming } from "../lib/postLocationDisclosureLifetime.js"; // census-media MD269 (a), lead ruling D-82; verifier F6 (release timing)

async function checkPostCommentsReadPermission(
  res: import("express").Response,
  post: { author_id: string; visibility: string; trip_id: string | null; post_status?: string | null; deleted_at?: string | null },
  userId: string,
  userClient: SupabaseClient, authorsPlace: "current" | "or_record" = "or_record", // what the author needs: the comments under their own post stay readable, sharing or writing there asks for "current"
): Promise<boolean> {
  const sc = getServiceClient();
  if (!sc || post.deleted_at != null || !(await filterCurrentPostAuthors(sc, userId, [post])).length) {
    sendError(res, "not_found", "Post not found");
    return false;
  }
  if (post.author_id === userId) {
    return checkEngagePermission(res, post, userId, userClient, authorsPlace);
  }
  if (!isPostPublished(post)) {
    sendError(res, "not_found", "Post not found");
    return false;
  }

  const viewerIsTripMember = needsTripMembershipCheck(post, userId)
    ? await isLiveTripMember(userClient, post.trip_id!, userId)
    : false;
  let viewerIsFollower = false;
  if (needsFollowerCheck(post, userId)) {
    const { data: followRow, error: followErr } = await userClient
      .from("user_follows")
      .select("follower_id")
      .eq("follower_id", userId)
      .eq("following_id", post.author_id)
      .maybeSingle();
    if (followErr) {
      sendError(res, "degraded_unavailable", "Could not check whether you follow this author. Please try again.");
      return false;
    }
    viewerIsFollower = !!followRow;
  }

  if (!decidePostReadable(post, userId, viewerIsTripMember, viewerIsFollower).readable) {
    sendError(res, "not_found", "Post not found");
    return false;
  }
  return true;
}
import { planPostMediaUploads, moderatedUploadKeys, uploadSummary, insertUploadRows, buildUploadRows, mediaUrlsFallback, projectedMedia } from "../lib/media/storageBackedPostMedia.js"; const EDIT_CANNOT_ADD_UPLOADS_MESSAGE = "Photos and videos are added when a post is created."; // 2026-10-24 video playback: the one authority for uploads named by media_urls


import { commentTypingStore, publishCommentTyping } from '../lib/commentTyping.js';
import { readBlockExclusions } from '../lib/exclusionSet.js'; import { withoutBlockedMembers } from '../lib/circleMembers.js';
/** Typing hints share the post's current audience and expire without a stored activity history. */
const handleCommentTyping = async (req: Request, res: Response) => {
  // Order by arrival, not by completion of asynchronous authorization reads.
  const arrivedAt = Date.now();
  const auth = await requireUser(req, res);
  if (!auth) return;
  const postId = String(req.params.postId);
  if (!isValidUuid(postId)) return sendError(res, 'invalid_payload', 'Invalid post id');
  const sc = getServiceClient();
  if (!sc) return sendError(res, 'server_not_configured', 'Service unavailable');
  const { data: post, error } = await sc.from('posts').select('id, author_id, visibility, trip_id, post_status, deleted_at, comments_setting').eq('id', postId).eq('status', 'active').maybeSingle();
  if (error) return sendError(res, 'degraded_unavailable', 'Comment activity is unavailable');
  if (!post) return sendError(res, 'not_found', 'Post not found');
  if (post.author_id !== auth.user.id && isExcluded(await readPairExclusion(sc, auth.user.id, post.author_id), post.author_id)) return sendError(res, 'not_found', 'Post not found');
  if (!(await checkPostCommentsReadPermission(res, post, auth.user.id, auth.client, req.method === 'POST' ? "current" : "or_record"))) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'POST') {
    if (typeof req.body?.typing !== 'boolean') return sendError(res, 'invalid_payload', 'typing must be a boolean');
    if (!checkRateLimit('comment_typing', auth.user.id, 60, 60_000).allowed) return sendError(res, 'rate_limited', 'Please try again shortly');
    const { data: privacy, error: privacyError } = await sc.from('user_privacy_settings').select('show_online_status').eq('user_id', auth.user.id).maybeSingle();
    if (privacyError) return sendError(res, 'degraded_unavailable', 'Comment activity is unavailable');
    if (req.body.typing) {
      const eligible = await commentTypingEligible(sc, post, auth.user.id);
      if (eligible === null) return sendError(res, 'degraded_unavailable', 'Comment activity is unavailable');
      if (!eligible) {
        publishCommentTyping(postId, auth.user.id, false, arrivedAt);
        return sendError(res, 'comments_limited', 'You cannot comment on this post');
      }
    }
    // An explicit online-status opt-out is honored; an absent row uses the schema default (true).
    publishCommentTyping(postId, auth.user.id, req.body.typing && privacy?.show_online_status !== false, arrivedAt);
    return void res.status(200).json({ ok: true });
  }
  const actors = commentTypingStore.actors(postId).filter(id => id !== auth.user.id);
  if (!actors.length) return void res.json({ ok: true, typingCount: 0 });
  const [blocks, privacy, outgoing, incoming] = await Promise.all([
    readBlockExclusions(sc, auth.user.id, { among: actors }),
    sc.from('user_privacy_settings').select('user_id, show_online_status').in('user_id', actors),
    sc.from('user_restrictions').select('restricted_id').eq('restrictor_id', auth.user.id).in('restricted_id', actors),
    sc.from('user_restrictions').select('restrictor_id').eq('restricted_id', auth.user.id).in('restrictor_id', actors),
  ]);
  if (!blocks.ok || privacy.error || outgoing.error || incoming.error || !Array.isArray(privacy.data) || !Array.isArray(outgoing.data) || !Array.isArray(incoming.data)) return sendError(res, 'degraded_unavailable', 'Comment activity is unavailable');
  const hidden = new Set([...blocks.ids, ...outgoing.data.map(row => row.restricted_id), ...incoming.data.map(row => row.restrictor_id)]);
  for (const row of privacy.data) if (row.show_online_status === false) hidden.add(row.user_id);
  const eligibility = await Promise.all(actors.map(id => commentTypingEligible(sc, post, id)));
  if (eligibility.some(value => value === null)) return sendError(res, 'degraded_unavailable', 'Comment activity is unavailable');
  actors.forEach((id, index) => { if (!eligibility[index]) hidden.add(id); });
  return void res.json({ ok: true, typingCount: actors.filter(id => !hidden.has(id)).length });
};
router.get('/posts/:postId/comments/typing', handleCommentTyping);
router.post('/posts/:postId/comments/typing', handleCommentTyping);

/** Matches top-level comment/reply eligibility; unreadable membership is not permission. */
async function commentTypingEligible(sc: SupabaseClient, post: { author_id: string; comments_setting?: string | null; trip_id: string | null }, userId: string): Promise<boolean | null> {
  if (userId === post.author_id) return true;
  const setting = post.comments_setting ?? 'everyone';
  if (setting === 'everyone') return true;
  if (setting === 'disabled') return false;
  if (setting === 'friends') {
    const { data, error } = await sc.from('friend_requests').select('id').eq('status', 'accepted')
      .or(`and(requester_id.eq.${userId},recipient_id.eq.${post.author_id}),and(requester_id.eq.${post.author_id},recipient_id.eq.${userId})`).limit(1);
    return error || !Array.isArray(data) ? null : data.length > 0;
  }
  if (setting === 'circle') {
    const { data, error } = await withoutBlockedMembers(sc, { ownerId: post.author_id, memberId: userId }, sc.from('circle_memberships').select('other_id').eq('user_id', post.author_id).eq('other_id', userId).maybeSingle());
    return error ? null : Boolean(data);
  }
  if (setting === 'trip_crew') {
    if (!post.trip_id) return false;
    try { return await isLiveTripMember(sc, post.trip_id, userId); } catch { return null; }
  }
  if (setting === 'verified') {
    const { data, error } = await sc.from('profiles').select('verified').eq('id', userId).maybeSingle();
    return error ? null : data?.verified === true;
  }
  return false;
}

import { LINKED_POST_SOURCE, checkPostMentions, enrichPostSpans, noteRetiringNames, noteUnsavedNames, savePostMentions, savedMentionReceipt } from './postEntityMentions.js';

const LINKS_UNFINISHED_MESSAGE = 'Your post is saved, but its event and place links are not finished. Send it again.';
const CAPTION_NOT_CHANGED_MESSAGE = 'We could not check the event and place links of this post. Nothing was changed. Please try again.';
/** Others may see it, so whoever it mentions has been told, with the links as they were sent. */
const isOut = (post: { post_status?: string | null; visibility?: string | null }) => (post.post_status ?? 'published') === 'published' && post.visibility !== 'private';

/**
 * A post that is not out yet, and of which neither the links nor their names could be
 * stored, must not stay: when it goes out, "@harbor night" would be read as the person
 * @harbor. One that has claimed an upload cannot be made twice, so it is finished when
 * it is sent again (answerReplay).
 */
async function undoUnlinkedPost(sc: SupabaseClient, post: { id: string }, claimedUpload: boolean, req: Request, res: Response): Promise<void> {
  const gone = claimedUpload ? false : !(await sc.from('posts').delete().eq('id', post.id)).error;
  if (!gone) req.log.error({ postId: post.id, flag: 'post_without_its_links' }, 'post create: a post that is not out is stored without its links');
  sendError(res, 'degraded_unavailable', gone ? 'We could not save the event and place links, so nothing was posted. Please try again.' : LINKS_UNFINISHED_MESSAGE);
}

import { isExactObjectPath } from "../lib/mediaUrl.js";

import { readPostAccess, type AskedPost } from "../lib/postReadAccess.js";
/** What hangs on a post opens for whom the post itself opens (lib/postReadAccess.ts). Answers and returns false otherwise. */
async function opensAsThePost(res: any, post: AskedPost, userId: string): Promise<boolean> {
  const read = await readPostAccess(getServiceClient(), userId, post);
  if (read === "unreadable") sendError(res, "degraded_unavailable", "Could not check whether you can open this post. Please try again.");
  if (read === "closed") sendError(res, "not_found", "Post not found");
  return read === "open";
}

// Declared below so that no cited line above moves; ESM hoists imports.
import { choicesForRecommendations, keepRecommendations, liftLanguages, readUntilEnough, recommendedPost } from "../lib/recommendationChoices.js"; import { refuseRetainedTripWrite } from "../lib/tripRetainedRecordGuard.js";

// What an author may do with a post that is not out: one that waits, or that they
// canceled, goes out by their word; one under review does not.
import { datePostedAgain, modeOfWaitingAgain, refusedWrite, returnPassportCopy, whyNotCancelled, whyNotOut, withdrawPassportCopy } from "../lib/authorRelease.js";

import { leaveOut, leaveOutBoth, newestFirst, pageOf, readByIds, readByPairs, readFirstByIds, ROWS_PER_READ } from "../lib/idParts.js";

/** A page of a feed. `cut`: it is short although the list goes on, because so much of what was looked at had to be left out. */
interface ReadOn { data: any[] | null; error: any; cut?: boolean }
const NOT_TO_THE_END = new Error("the page is short, but there are older posts that were not looked at");

// ── A comment or reply that is sent again ────────────────────────────────────
import { derivedUuid } from "../services/memory/memoryIdentity.js";

/**
 * Stores a comment or a reply once. The app sends an Idempotency-Key with what somebody wrote and keeps it until it hears
 * that it was stored; the row's id follows from it, so the same words sent again meet the row they made before. That row is
 * the answer (`repeated`: nobody is told a second time), or none is, when it was deleted since. Without a key, as from
 * an older app, every request is a new comment.
 */
async function storeComment(sc: SupabaseClient, row: { post_id: string; user_id: string; body: string; parent_comment_id?: string }, key: string | undefined): Promise<{ data: any; error: { message: string } | null; repeated: boolean }> {
  const columns = "id, post_id, user_id, body, created_at, updated_at, parent_comment_id";
  const id = key && key.length <= 200 ? derivedUuid("post-comment-v1", JSON.stringify([row.user_id, row.post_id.toLowerCase(), row.parent_comment_id?.toLowerCase() ?? null, key, row.body])) : null;
  const comment: Record<string, unknown> = { post_id: row.post_id, user_id: row.user_id, body: row.body };
  if (row.parent_comment_id !== undefined) comment["parent_comment_id"] = row.parent_comment_id;
  if (id) comment["id"] = id;
  const made = await sc.from("posts_comments").insert(comment).select(columns).single();
  if (!id || (made.error as { code?: string } | null)?.code !== "23505") return { data: made.data, error: made.error, repeated: false };
  const stored = await sc.from("posts_comments").select(columns).eq("id", id).is("deleted_at", null).maybeSingle();
  return { data: stored.data, error: stored.error, repeated: true };
}

/** Storage already holds a file with this name. */
const nameTaken = (error: any): boolean => String(error?.statusCode) === "409" || error?.error === "Duplicate";

/** Whether the file with this name is the one that was to be stored. An unreadable file is not. */
async function holdsSameBytes(sc: any, path: string, bytes: Buffer): Promise<boolean> {
  const { data, error } = await sc.storage.from(STORAGE_BUCKET).download(path);
  return !error && Boolean(data) && bytes.equals(Buffer.from(await data.arrayBuffer()));
}

const FEED_UNFILTERED = "Feed privacy filter unavailable";

/** The rows whose author's posts this person may read now, as when one post is opened: nobody banned or suspended. Null: that could not be read. */
const readableNow = (sc: any, viewerId: string, rows: any[]): Promise<any[] | null> => filterCurrentPostAuthors(sc, viewerId, rows, { throwOnUnavailable: true }).catch(() => null);
