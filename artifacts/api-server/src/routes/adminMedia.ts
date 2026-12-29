/**
 * Admin Media Review routes
 *
 * Mounted at /api (full paths: /api/admin/media/...)
 * All routes require profiles.role = 'admin'.
 *
 * GET  /api/admin/media/processing-failures  — items stuck in non-ready states
 * GET  /api/admin/media/reported             — items with unreviewed reports
 * GET  /api/admin/media/wrong-place          — wrong-place reports for Gems
 * GET  /api/admin/media/gems-pending         — Gems submissions awaiting review
 * GET  /api/admin/media/ai-provenance        — items labelled illustrative/AI-generated
 * POST /api/admin/media/:id/moderate         — approve | reject | flag | delete
 *
 * `reject` HIDES (status flip, reversible, leaves Storage untouched).
 * `delete` withdraws and retains post_media with an atomic admin audit.
 * Permanent erasure requires separate explicit admin authorization.
 *
 * Schema notes (live DB):
 *   reports: target_type, target_id, reason_code, reason_detail, moderation_notes,
 *            reviewed_by, reviewed_at — status: open|in_review|resolved|dismissed (lib/moderationCounts.ts)
 *   hidden_gems: status enum = pending|active|hidden|merged
 *                (no reviewed_by/reviewed_at/review_notes columns)
 *   posts: post_status column (not moderation_status); pending_safety_review for flagging, private for a rejection
 *   post_media: processing_status, moderation_status (on post_media, not posts)
 */

import { afterRelease } from "../lib/postReleaseEffects.js"; import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { sendError } from "../lib/http.js";
import { requireAdmin } from "../lib/requireAdmin.js";
import { listMemoryMediaBindings, reconcileMemoryMediaBinding, MemoryMediaBindingConflict } from "../services/memory/memoryMediaBinding.js";
import { resolveStoragePath } from "../lib/storagePath.js";
import { resolveContentOwnerDetailed, type ContentOwnerOutcome } from "../lib/contentOwner.js"; import { syncPostPlace } from "../lib/places/postPlace.js"; import { notifyPostApproved } from "../services/notifications/postDecisionNotifier.js";
import { logModerationAction, checkContentReportLink } from "../lib/moderationAudit.js"; import { UNRESOLVED_REPORT_STATUSES, exactListCount, listTotalRefusal, parseLegacyReportStatusFilter, parseListPage } from "../lib/moderationCounts.js"; import { moveLegacyReport, LEGACY_REPORT_CLOSE_READ } from "../lib/legacyReportClose.js";
import { keptReportsOr500, leaveOutIds, readWithoutKept, refusedAsOwnReport, refusedOwnContent } from "../lib/adminOwnCases.js"; import { affectedRows } from "../lib/affectedRows.js"; import { applyCanonicalModerationDecision, type CanonicalModerationOutcome } from "../services/media/MediaModerationService.js"; import { NOT_WITHDRAWN_FILTER } from "../services/hiddenGems/gemWithdrawal.js"; import { BEFORE_REVIEW_COLUMNS, draftColumns, hiddenByModerator, isUnderReview, stateBeforeReview, tellAuthorPostTakenDown, wasTakenDownBefore, UNDER_REVIEW, type PostState } from "../lib/postRejection.js";

const router = Router();

const memoryBindingPage = z.object({ after: z.string().uuid().optional(), memoryId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional() }).strict();
const memoryBindingReview = z.object({ assetId: z.string().uuid(), reviewedUrlHash: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string().trim().min(1).max(1000) }).strict();

router.get("/admin/media/memory-bindings", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const page = memoryBindingPage.safeParse(req.query);
  if (!page.success) { sendError(res, "invalid_payload", "Invalid Memory reference page"); return; }
  res.setHeader("Cache-Control", "no-store");
  try { res.json(await listMemoryMediaBindings(admin.sc, page.data)); }
  catch { sendError(res, "degraded_unavailable", "Memory references could not be verified. Refresh before reviewing."); }
}));

router.post("/admin/media/memory-bindings/:itemId/reconcile", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const item = z.string().uuid().safeParse(req.params.itemId), review = memoryBindingReview.safeParse(req.body);
  if (!item.success || !review.success) { sendError(res, "invalid_payload", "A reviewed source and reason are required"); return; }
  res.setHeader("Cache-Control", "no-store");
  try { res.json({ ok: true, ...await reconcileMemoryMediaBinding(admin.sc, admin.userId, item.data,
    review.data.assetId, review.data.reason, review.data.reviewedUrlHash) }); }
  catch (error) {
    if (error instanceof MemoryMediaBindingConflict) { sendError(res, "conflict", "The Memory reference changed or cannot be reconciled. Refresh the review."); return; }
    sendError(res, "degraded_unavailable", "Reconciliation could not be confirmed. Refresh before retrying.");
  }
}));

// ── Image dimension parsers ───────────────────────────────────────────────────
// Each parser takes a Buffer containing the first 64 KB of the file and returns
// { width, height } on success or null when the format is not recognised or the
// header is incomplete.  Only the image-specific formats are handled here;
// video objects (mp4, mov, …) return null from all parsers and are handled by
// writing file_size_bytes only.

/** JPEG — walk SOF (Start-Of-Frame) markers (FFC0–FFCB, excl. FFC4/FFC8). */
function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 10) return null;
  if (buf[0] !== 0xFF || buf[1] !== 0xD8) return null; // must start with SOI

  let i = 2;
  while (i < buf.length - 8) {
    if (buf[i] !== 0xFF) { i++; continue; }
    const type = buf[i + 1]!;
    const isSOF =
      (type >= 0xC0 && type <= 0xC3) ||
      (type >= 0xC5 && type <= 0xC7) ||
      (type >= 0xC9 && type <= 0xCB);
    if (isSOF) {
      // Layout: [FF][type(1)] [length(2)] [precision(1)] [height(2)] [width(2)]
      const height = ((buf[i + 5]! << 8) | buf[i + 6]!) >>> 0;
      const width  = ((buf[i + 7]! << 8) | buf[i + 8]!) >>> 0;
      if (width > 0 && height > 0) return { width, height };
    }
    if (i + 3 >= buf.length) break;
    const segLen = ((buf[i + 2]! << 8) | buf[i + 3]!) >>> 0;
    if (segLen < 2) break;
    i += 2 + segLen;
  }
  return null;
}

/**
 * PNG — fixed IHDR chunk at offset 8.
 * Signature (8 bytes): 89 50 4E 47 0D 0A 1A 0A
 * IHDR layout: [length(4)] ["IHDR"(4)] [width(4)] [height(4)]
 */
function parsePngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  if (
    buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4E || buf[3] !== 0x47 ||
    buf[4] !== 0x0D || buf[5] !== 0x0A || buf[6] !== 0x1A || buf[7] !== 0x0A
  ) return null;
  const width  = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * WebP — three sub-formats (VP8 lossy, VP8L lossless, VP8X extended).
 * Container: RIFF[size(4)]WEBP[chunk-type(4)]…
 */
function parseWebpDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  if (
    buf[0] !== 0x52 || buf[1] !== 0x49 || buf[2] !== 0x46 || buf[3] !== 0x46 || // RIFF
    buf[8] !== 0x57 || buf[9] !== 0x45 || buf[10] !== 0x42 || buf[11] !== 0x50   // WEBP
  ) return null;

  const variant = buf.toString("ascii", 12, 16);
  if (variant === "VP8 ") {
    // Lossy: 3-byte sync (9D 01 2A) at byte 23, then width/height as 14-bit LE
    if (buf.length < 30) return null;
    const width  = (buf.readUInt16LE(26) & 0x3FFF) + 1;
    const height = (buf.readUInt16LE(28) & 0x3FFF) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (variant === "VP8L") {
    // Lossless: signature byte 0x2F at offset 20, then 14-bit packed width/height
    if (buf.length < 25 || buf[20] !== 0x2F) return null;
    const bits   = buf.readUInt32LE(21);
    const width  = (bits & 0x3FFF) + 1;
    const height = ((bits >>> 14) & 0x3FFF) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (variant === "VP8X") {
    // Extended: width-1 (3 bytes LE) at offset 24, height-1 (3 bytes LE) at 27
    if (buf.length < 30) return null;
    const width  = (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16)) + 1;
    const height = (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16)) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

/**
 * Try JPEG → PNG → WebP in order.  Returns null for unrecognised formats
 * (HEIC, video, etc.) — those rows still receive file_size_bytes if available.
 */
function parseDimensions(buf: Buffer): { width: number; height: number } | null {
  return parseJpegDimensions(buf) ?? parsePngDimensions(buf) ?? parseWebpDimensions(buf) ?? null;
}

/**
 * Fetch up to maxBytes of a URL's body, even when the server ignores the Range
 * header and returns the full file.  The stream is cancelled after maxBytes to
 * avoid reading megabytes into memory.
 */
async function fetchBounded(url: string, maxBytes: number): Promise<Buffer> {
  const resp = await fetch(url, { headers: { Range: `bytes=0-${maxBytes - 1}` } });
  if (!resp.ok && resp.status !== 206) {
    throw new Error(`HTTP ${resp.status}`);
  }
  if (!resp.body) throw new Error("No response body");

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (value.length >= remaining) {
        chunks.push(value.slice(0, remaining));
        total += remaining;
        break;
      }
      chunks.push(value);
      total += value.length;
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks);
}

// ── Pagination helper ─────────────────────────────────────────────────────────

function parsePagination(query: any): { page: number; limit: number; offset: number } {
  // wave 5: `Number("abc")` is NaN and NaN survived Math.max, so ?page=abc served `.range(NaN, NaN)` — an empty page reading as "nothing here", page: null.
  // A page or limit that is not a positive whole number is the default (the house rule, lib/moderationCounts.ts parseListPage); `pagination` names what was served.
  return parseListPage(query, 20, 100);
}

// ── GET /admin/media/processing-failures ─────────────────────────────────────

router.get("/admin/media/processing-failures", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const { page, limit, offset } = parsePagination(req.query);

  // Find post_media rows that are not in a terminal-success state.
  // Select list deliberately static so the column checker can resolve it.
  const { data, error, count } = await sc
    .from("post_media")
    .select(
      "id, post_id, media_type, processing_status, moderation_status, public_url, thumbnail_url, storage_path, storage_bucket, created_at, updated_at",
      { count: "exact" },
    )
    // `post_media.processing_status` is TEXT with a CHECK permitting exactly
    // pending | ready | failed. "error", "processing" and "queued" are not
    // among them — three of the five arms could never match a row. The column
    // is CHECK-constrained rather than an enum, so PostgREST did not raise and
    // the queue merely under-reported rather than emptying. Both real
    // non-terminal-success states are kept.
    .in("processing_status", ["failed", "pending"])
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { sendError(res, "db_error", error.message); return; } const total = exactListCount(count, data, offset); // never `count ?? 0`: the tab pages on it (wave 5)
  if (total === null) { sendError(res, "db_error", listTotalRefusal("processing-failures"), { exposeDetail: true }); return; }
  const rows: any[] = data as any[];
  const postIds = [...new Set(rows.map((r) => r.post_id).filter(Boolean))];

  let postMap: Record<string, { author_id: string; has_video: boolean; visibility: string }> = {};
  if (postIds.length > 0) {
    const { data: posts, error: postsErr } = await sc
      .from("posts")
      .select("id, author_id, has_video, visibility")
      .in("id", postIds);
    if (postsErr || !Array.isArray(posts)) { sendError(res, "db_error", `The items' posts could not be read (post): ${postsErr?.message ?? "no rows answered"}. A null post would read as "no post". Retry.`, { exposeDetail: true }); return; } for (const p of posts) postMap[p.id] = p;
  }

  res.json({
    items: rows.map((r) => ({ ...r, post: postMap[r.post_id] ?? null })),
    pagination: { page, limit, total, hasMore: total > offset + limit },
  });
}));

// ── GET /admin/media/reported ─────────────────────────────────────────────────
// Uses the unified reports table: target_type = 'post'; status = the UNRESOLVED set (open + in_review) unless asked

router.get("/admin/media/reported", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const { page, limit, offset } = parsePagination(req.query);
  const status = parseLegacyReportStatusFilter(req.query.status); // default UNRESOLVED: an exact 'open' default hid every in_review (flagged / content-hidden) report from this tab
  if (!status.ok) { sendError(res, "invalid_payload", status.message); return; } // a word no report carries is refused by name, never answered with an empty queue
  let query = sc
    .from("reports")
    .select("id, reporter_id, target_type, target_id, reason_code, reason_detail, moderation_notes, severity, status, reviewed_by, reviewed_at, created_at, updated_at", { count: "exact" })
    .eq("target_type", "post");
  const kept = await keptReportsOr500(req, res, sc, admin.userId, "reports", (q) => status.statuses ? q.eq("target_type", "post").in("status", status.statuses) : q.eq("target_type", "post")); if (!kept) return;
  if (status.statuses) query = query.in("status", status.statuses);

  query = query
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  const { data, error, count } = await readWithoutKept(kept, (ids) => leaveOutIds(query, ids), { from: offset, limit });
  if (error) { sendError(res, "db_error", error.message); return; } const total = exactListCount(count, data, offset); // never `count ?? 0`
  if (total === null) { sendError(res, "db_error", listTotalRefusal("reported posts"), { exposeDetail: true }); return; }
  const rows: any[] = data as any[];

  // Enrich with primary media thumbnail
  const postIds = [...new Set(rows.map((r) => r.target_id).filter(Boolean))];
  let mediaMap: Record<string, { media_type: string; public_url: string | null; thumbnail_url: string | null }> = {};
  if (postIds.length > 0) {
    const { data: media, error: mediaErr } = await sc
      .from("post_media")
      .select("post_id, media_type, public_url, thumbnail_url")
      .in("post_id", postIds)
      .eq("sort_order", 0);
    if (mediaErr || !Array.isArray(media)) { sendError(res, "db_error", `The reported posts' media could not be read (primaryMedia): ${mediaErr?.message ?? "no rows answered"}. A null primaryMedia would read as "no media". Retry.`, { exposeDetail: true }); return; } for (const m of media) {
      if (!mediaMap[m.post_id]) mediaMap[m.post_id] = m;
    }
  }

  res.json({
    items: rows.map((r) => ({ ...r, primaryMedia: mediaMap[r.target_id] ?? null })),
    pagination: { page, limit, total, hasMore: total > offset + limit },
  });
}));

// ── GET /admin/media/wrong-place ──────────────────────────────────────────────
// Wrong-place reports: reports against hidden_gem entities

router.get("/admin/media/wrong-place", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const { page, limit, offset } = parsePagination(req.query);
  const status = parseLegacyReportStatusFilter(req.query.status); // default UNRESOLVED (open + in_review), as /admin/media/reported
  if (!status.ok) { sendError(res, "invalid_payload", status.message); return; }
  let query = sc
    .from("reports")
    .select("id, reporter_id, target_type, target_id, reason_code, reason_detail, moderation_notes, severity, status, reviewed_by, reviewed_at, created_at, updated_at", { count: "exact" })
    .eq("target_type", "hidden_gem");
  const kept = await keptReportsOr500(req, res, sc, admin.userId, "reports", (q) => status.statuses ? q.eq("target_type", "hidden_gem").in("status", status.statuses) : q.eq("target_type", "hidden_gem")); if (!kept) return;
  if (status.statuses) query = query.in("status", status.statuses);

  query = query
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  const { data, error, count } = await readWithoutKept(kept, (ids) => leaveOutIds(query, ids), { from: offset, limit });
  if (error) { sendError(res, "db_error", error.message); return; } const total = exactListCount(count, data, offset); // never `count ?? 0`
  if (total === null) { sendError(res, "db_error", listTotalRefusal("wrong-place reports"), { exposeDetail: true }); return; }
  res.json({
    items: data,
    pagination: { page, limit, total, hasMore: total > offset + limit },
  });
}));

// ── GET /admin/media/gems-pending ─────────────────────────────────────────────
// Hidden gems with status = 'pending' (submitted, not yet approved/rejected)

router.get("/admin/media/gems-pending", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const { page, limit, offset } = parsePagination(req.query);

  // hidden_gems columns: id, name, category, city, description, vibe_tags,
  // submitted_by, status, image_url, created_at, updated_at.
  // There is no place_id column — the gem itself carries name/category/city.
  const { data, error, count } = await sc
    .from("hidden_gems")
    .select("id, name, category, city, submitted_by, status, description, vibe_tags, image_url, created_at, updated_at", { count: "exact" })
    .eq("status", "pending").or(NOT_WITHDRAWN_FILTER).or(`submitted_by.is.null,submitted_by.neq.${admin.userId}`) // one its submitter removed needs no review; a colleague decides about their own
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { sendError(res, "db_error", error.message); return; } const total = exactListCount(count, data, offset); // never `count ?? 0`
  if (total === null) { sendError(res, "db_error", listTotalRefusal("pending gems"), { exposeDetail: true }); return; }
  res.json({
    items: data,
    pagination: { page, limit, total, hasMore: total > offset + limit },
  });
}));

// ── GET /admin/media/ai-provenance ────────────────────────────────────────────
// Media items sourced from AI generation (generated_visuals, non-place entities)

router.get("/admin/media/ai-provenance", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const { page, limit, offset } = parsePagination(req.query);

  // Scope to entity_type='post' so every item is backed by a real post row and
  // the moderate action (updating posts.post_status) is guaranteed to match.
  const { data, error, count } = await sc
    .from("generated_visuals")
    .select("id, entity_type, entity_id, image_source_type, accuracy_status, source_url, generated_with_ai, disclaimer_required, created_at", { count: "exact" })
    .eq("generated_with_ai", true)
    .eq("entity_type", "post")
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { sendError(res, "db_error", error.message); return; } const total = exactListCount(count, data, offset); // never `count ?? 0`
  if (total === null) { sendError(res, "db_error", listTotalRefusal("AI-provenance"), { exposeDetail: true }); return; }
  res.json({
    items: data,
    pagination: { page, limit, total, hasMore: total > offset + limit },
  });
}));

// ── POST /admin/media/backfill-dimensions ─────────────────────────────────────
/**
 * Paginated backfill: populate width, height, and/or file_size_bytes for
 * post_media rows with processing_status='ready' that are still missing one or
 * more of those fields.
 *
 * DESIGN
 * ──────
 * Supported image types (JPEG/PNG/WebP) need all three fields.
 * Video/HEIC and any other format can only be backfilled for file_size_bytes
 * (dimensions require a media decoder not available here).
 *
 * The candidate set is therefore composed of two non-overlapping groups:
 *   A) Any media type where file_size_bytes IS NULL.
 *   B) Supported image types where width IS NULL OR height IS NULL
 *      AND file_size_bytes IS NOT NULL (already handled in a previous batch).
 *
 * Group B is image-only so that video/HEIC rows — which will always have NULL
 * width/height after their file_size is written — never re-enter the set.
 *
 * BATCH CONTRACT
 * ──────────────
 * Body (optional): { limit?: 1–50, after_id?: string }
 *   limit    — rows per call, default 20, max 50.
 *   after_id — opaque cursor: the last id returned by the previous batch.
 *              Omit on the first call.
 * Response includes next_cursor (null when the backfill is complete).
 *
 * SECURITY
 * ────────
 * Only objects whose storage_path resolves to a trusted bucket/path are
 * fetched.  The public_url column is never used as a fetch target to prevent
 * SSRF.  fetchBounded() hard-caps the download at 64 KB regardless of whether
 * the server honours the Range header, so no multi-megabyte original is ever
 * buffered in this process.
 */

// Media types for which parseDimensions() can extract width/height.
const DIMENSION_SUPPORTED_TYPES = new Set([
  "image/jpeg", "image/jpg", "image/png", "image/webp",
]);

const backfillSchema = z.object({
  limit:    z.number().int().min(1).max(50).optional().default(20),
  after_id: z.string().uuid().optional(),
});

router.post("/admin/media/backfill-dimensions", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const parsed = backfillSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.errors[0]?.message ?? "Invalid body");
    return;
  }
  const { limit, after_id: afterId } = parsed.data;

  // ── Build candidate set ────────────────────────────────────────────────────
  // Two queries, each keyset-paginated by id.  They are unioned client-side
  // because PostgREST cannot express the compound type-conditional predicate in
  // a single query without nested AND/OR that supabase-js does not support.

  type Row = {
    id: string;
    storage_path: string | null;
    storage_bucket: string | null;
    media_type: string | null;
    mime_type: string | null;
    width: number | null;
    height: number | null;
    file_size_bytes: number | null;
  };

  // mime_type holds the MIME string (image/jpeg, image/png, image/webp, …).
  // media_type is the coarse enum ('image' | 'video') — not suitable for
  // MIME-specific filtering.
  const COLS = "id, storage_path, storage_bucket, media_type, mime_type, width, height, file_size_bytes";

  // Group A: any type missing file_size_bytes.
  let qA = sc
    .from("post_media")
    .select(COLS)
    .eq("processing_status", "ready")
    .is("file_size_bytes", null)
    .order("id", { ascending: true })
    .limit(limit);
  if (afterId) qA = qA.gt("id", afterId);

  // Group B: supported image MIME types where dimensions are missing and
  // file_size is already populated (avoids duplicates with Group A).
  // Filtered on mime_type (the full MIME string), not media_type (coarse enum).
  let qB = sc
    .from("post_media")
    .select(COLS)
    .eq("processing_status", "ready")
    .in("mime_type", [...DIMENSION_SUPPORTED_TYPES])
    .or("width.is.null,height.is.null")
    .not("file_size_bytes", "is", null)
    .order("id", { ascending: true })
    .limit(limit);
  if (afterId) qB = qB.gt("id", afterId);

  const [resA, resB] = await Promise.all([qA, qB]);
  if (resA.error) { sendError(res, "db_error", resA.error.message); return; }
  if (resB.error) { sendError(res, "db_error", resB.error.message); return; }

  // Merge + dedup by id + sort + take first `limit` rows.
  const merged = new Map<string, Row>();
  for (const r of [...(resA.data ?? []), ...(resB.data ?? [])]) {
    if (!merged.has(r.id)) merged.set(r.id, r as Row);
  }
  const candidates: Row[] = [...merged.values()]
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .slice(0, limit);

  // ── Process each candidate ─────────────────────────────────────────────────

  const results: Array<{
    id: string;
    status: "ok" | "skip" | "error";
    width?: number;
    height?: number;
    file_size_bytes?: number;
    note?: string;
    error?: string;
  }> = [];

  for (const row of candidates) {
    try {
      // ── Resolve a signed URL from our own Storage ────────────────────────
      // public_url is deliberately not used — following caller-supplied URLs
      // would be an SSRF risk.  Only objects we can sign from the trusted
      // storage bucket are eligible.
      const bucket = row.storage_bucket ?? "post-media";
      const ref = resolveStoragePath(row.storage_path, bucket);

      if (ref.kind !== "path" || !isExactObjectPath(bucket, ref.path)) {
        results.push({
          id:     row.id,
          status: "skip",
          error:  `storage_path unresolvable (kind='${ref.kind}') — only trusted Storage objects are backfilled`,
        });
        continue;
      }

      const { data: signed, error: signErr } = await (sc.storage as any)
        .from(bucket)
        .createSignedUrl(ref.path, 300); // 5-minute TTL, single use
      if (signErr || !(signed as any)?.signedUrl) {
        results.push({
          id:     row.id,
          status: "error",
          error:  `createSignedUrl failed: ${signErr?.message ?? "no URL returned"}`,
        });
        continue;
      }
      const signedUrl = (signed as any).signedUrl as string;

      // ── HEAD → Content-Length (file_size_bytes) ──────────────────────────
      let fileSize: number | null = null;
      try {
        const headResp = await fetch(signedUrl, { method: "HEAD" });
        if (headResp.ok || headResp.status === 206) {
          const cl = Number(headResp.headers.get("content-length") ?? "0");
          if (cl > 0) fileSize = cl;
        }
      } catch {
        // Non-fatal — carry on to dimension extraction.
      }

      // ── Bounded fetch → first 64 KB → dimensions (image types only) ──────
      // fetchBounded() hard-caps at 64 KB even when the server ignores the
      // Range header, so a 9 MB original is never fully buffered.
      let dims: { width: number; height: number } | null = null;
      // needDims is gated on mime_type (the full MIME string), not media_type
      // (the coarse 'image'|'video' enum).  DIMENSION_SUPPORTED_TYPES contains
      // MIME values, so checking media_type against it would always be false.
      const needDims =
        (row.width === null || row.height === null) &&
        DIMENSION_SUPPORTED_TYPES.has(row.mime_type ?? "");
      if (needDims) {
        try {
          const buf = await fetchBounded(signedUrl, 65536);
          dims = parseDimensions(buf);
        } catch (e: any) {
          results.push({ id: row.id, status: "error", error: `Fetch failed: ${String(e?.message ?? e)}` });
          continue;
        }
      }

      // ── Build patch: only update fields that are currently NULL ───────────
      const patch: Record<string, number> = {};
      if (row.width           === null && dims)              patch.width           = dims.width;
      if (row.height          === null && dims)              patch.height          = dims.height;
      if (row.file_size_bytes === null && fileSize !== null) patch.file_size_bytes = fileSize;

      if (Object.keys(patch).length === 0) {
        results.push({ id: row.id, status: "skip", note: "Nothing to update after fetch" });
        continue;
      }

      // `.select()` makes the statement RETURNING, which is the only way to
      // learn what it matched: a zero-row UPDATE resolves `{ data: null,
      // error: null }` — byte-identical to a successful one — so the previous
      // `if (updateErr) ... else status:"ok"` reported a backfilled row for a
      // post_media id that had been hard-deleted since the candidate SELECT.
      // The batch summary counts those in `ok`, and an operator draining this
      // backfill by watching `ok` vs `candidates` would see a clean pass over
      // rows it never wrote.
      const { data: updatedRows, error: updateErr } = await sc
        .from("post_media")
        .update(patch)
        .eq("id", row.id)
        .select("id");

      if (updateErr) {
        results.push({ id: row.id, status: "error", error: updateErr.message });
      } else if (affectedRows(updatedRows) === 0) {
        results.push({
          id:     row.id,
          status: "error",
          error:  "update matched no row (media deleted since the candidate scan) — nothing was backfilled",
        });
      } else {
        const note = needDims && !dims
          ? `Dimensions not parsed (unsupported format: ${row.mime_type ?? row.media_type ?? "unknown"})`
          : undefined;
        results.push({
          id:     row.id,
          status: "ok",
          ...(patch.width           !== undefined ? { width:           patch.width }           : {}),
          ...(patch.height          !== undefined ? { height:          patch.height }          : {}),
          ...(patch.file_size_bytes !== undefined ? { file_size_bytes: patch.file_size_bytes } : {}),
          ...(note ? { note } : {}),
        });
      }
    } catch (e: any) {
      results.push({ id: row.id, status: "error", error: String(e?.message ?? e) });
    }
  }

  // ── Cursor ────────────────────────────────────────────────────────────────
  // next_cursor is the id of the last row in this batch.  Pass it as after_id
  // in the next call.  When null, the backfill is complete.
  const lastId = candidates.length > 0
    ? candidates[candidates.length - 1]!.id
    : null;
  const isComplete = candidates.length < limit;

  res.json({
    candidates:   candidates.length,
    ok:           results.filter((r) => r.status === "ok").length,
    skipped:      results.filter((r) => r.status === "skip").length,
    failed:       results.filter((r) => r.status === "error").length,
    next_cursor:  isComplete ? null : lastId,
    results,
  });
}));

// ── POST /admin/media/:id/moderate ────────────────────────────────────────────

/**
 * `delete` is a SEPARATE action from `reject`, deliberately.
 *
 * `reject` remains what it was: a status flip to `moderation_status='rejected'`
 * that hides the media and can be undone by approving again. It does NOT touch
 * Storage. A withdrawn source requires the dedicated recovery flow; ordinary
 * approval must not reactivate it or bypass its retained state.
 *
 * `delete` withdraws the source and retains bytes for recovery. Its audit
 * commits with that transition; it does not authorize permanent erasure.
 */
const moderateSchema = z.object({
  action: z.enum(["approve", "reject", "flag", "delete"]),
  target: z.enum(["post", "post_media", "hidden_gem", "report"]).optional().default("post"),
  reason: z.string().min(1).max(500).optional(),
});

router.post("/admin/media/:id/moderate", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { userId, sc } = admin;

  const { id } = req.params;
  if (!id) { sendError(res, "invalid_payload", "id is required"); return; }

  const parsed = moderateSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.errors[0]?.message ?? "Invalid body");
    return;
  }
  const { action, target, reason } = parsed.data; if (action === "delete" && target !== "post_media") { sendError(res, "invalid_payload", "Only a photo or video can be deleted here (target post_media). To take anything else down, reject it."); return; } // it fell through to "flag", and answered ok for a deletion
  const now = new Date().toISOString();

  /**
   * What happened to the user-scoped audit row for this action. Reported to the
   * operator in the response, because until now it was reported to nobody.
   *
   * ── THE DEFECT THIS REPLACES ───────────────────────────────────────────────
   * Every branch below read the content owner and then wrote the audit row
   * inside `if (ownerId) { … }` — with NO else and NO log — AFTER the content
   * status change had already committed. `resolveContentOwner` returns null for
   * four different reasons, one of which is "the lookup could not RUN"
   * (supabase-js resolves on a database error; see lib/contentOwner.ts). So a
   * moderator could remove a post, get `{ ok: true }`, and leave behind no
   * moderation_actions row at all, with nothing written anywhere saying so.
   * That is a moderation action that is not accountable to anyone, produced by a blink.
   *
   * The status flip cannot be un-committed by the time the owner is resolved,
   * so this does not pretend to fail closed on the status-flip branches — it
   * makes the skip LOUD and puts it in the response. The `delete` branch IS
   * different: there the audit genuinely precedes the destruction, so a failed
   * lookup refuses before any bytes are removed (see that branch).
   */
  const link = await checkContentReportLink(sc, (req.body as any)?.report_id, target, id, admin.userId); if (!link.ok) { sendError(res, link.code, link.message); return; } // TV-4a: the moderation report this answers, checked against the content OWNER before anything is written
  type AuditOutcome = "recorded" | "skipped_no_owner" | "skipped_owner_lookup_failed" | "not_applicable";
  let auditOutcome: AuditOutcome = "not_applicable"; let canonicalOutcome: CanonicalModerationOutcome | null = null; let postcardSync: PostcardModerationSync | null = null; let authorTold: boolean | undefined; let postStatus: PostState | null = null; // census-media §37.9; authorTold: a rejected post only

  /**
   * Resolve the owner and say, out loud, which of the four outcomes happened.
   * `lookup_failed` is NOT a fact about the content and never reports as
   * "unowned".
   */
  const resolveOwnerLoudly = async (
    entityType: string,
  ): Promise<{ ownerId: string | null; outcome: ContentOwnerOutcome }> => {
    const r = await resolveContentOwnerDetailed(sc, entityType, id);
    if (r.outcome === "lookup_failed") {
      auditOutcome = "skipped_owner_lookup_failed";
      req.log.error(
        { err: r.error, entityType, id, action, adminUserId: userId },
        "admin media moderate: owner lookup COULD NOT RUN — this moderation action has NO audit row, " +
          "and the reason is an unreadable database, not unowned content",
      );
    } else if (!r.ownerUserId) {
      auditOutcome = "skipped_no_owner";
      req.log.warn(
        { entityType, id, action, outcome: r.outcome, adminUserId: userId },
        "admin media moderate: no accountable user for this content — user-scoped audit row skipped",
      );
    }
    return { ownerId: r.ownerUserId, outcome: r.outcome };
  };

  // Moderating content off the audit trail is how it goes unaccountable. Every
  // status-flip branch below writes the SAME owner-scoped moderation_actions row
  // the routes/admin.ts report paths write, via the shared helper, fail-closed.
  // A content status flip maps to a content-level action_type.
  const contentActionType =
    action === "approve" ? "content_approved" :
    action === "reject"  ? "content_removed" :
    "content_flagged";

  // Each branch selects the updated row (count) to detect zero-match (false positive).
  if (target === "post") {
    // "approve" says that nothing is wrong with the post, and no more: one that waited waits again,
    // and one that its author had cancelled stays cancelled (decideAboutPost, at the end of this file).
    if (await refusedOwnContent(req, res, sc, userId, "posts", id)) return; const decision = await decideAboutPost(sc, id, action === "approve" ? "approve" : action === "reject" ? "reject" : "flag");
    if (!decision.ok) {
      sendError(res, decision.code, decision.message);
      return;
    }
    postStatus = decision.is; // told below: after an approval the post may still wait, or stay cancelled
    // Its stamps and notices, when it is out now and was not. Also out of a review that began
    // before anybody saw it, or in which its author has mentioned somebody.
    if (decision.is === "published" && decision.was !== "published") {
      await afterRelease(sc, id, req.log);
    }
    await syncPostPlace(sc, id); // a post taken down takes the place it had added off the shared list; one approved adds it (lib/places/postPlace)

    // The audit row keeps the state that the decision replaced, under the name that
    // `remove_reported_content` (migration 4004) gave it: an approval finds the way back there.
    // Audit against the post OWNER (fail-closed). Skip the user-scoped row only
    // when no accountable owner resolves — never fabricate one, and never skip
    // it in silence (see resolveOwnerLoudly / auditOutcome above).
    const { ownerId } = await resolveOwnerLoudly("post");
    if (ownerId) {
      const audit = await logModerationAction(
        sc, ownerId, userId, contentActionType, reason ?? null,
        { target: "post", target_type: "post", target_id: id, previous_post_status: decision.was, ...link.metadata },
      );
      if (!audit.ok) { sendError(res, "db_error", `Audit write failed: ${audit.error}`, { exposeDetail: true }); return; }
      auditOutcome = "recorded"; if (action === "reject" && (decision.was !== decision.is || !(await wasTakenDownBefore(sc, id, ownerId)))) authorTold = await tellAuthorPostTakenDown(sc, { id, authorId: ownerId }, reason, req.log); else if (action === "approve" && decision.was !== decision.is) await notifyPostApproved(sc, { id, authorId: ownerId }, decision.is, req.log);
    }

  } else if (target === "post_media" && action === "delete") { if (await refusedOwnContent(req, res, sc, userId, "post_media", id)) return;
    const { data: row, error: readErr } = await sc.from("post_media")
      .select("id,user_id,post_id,processing_status,moderation_status,public_url,deleted_at,recovery_snapshot")
      .eq("id", id).maybeSingle();
    if (readErr) { sendError(res, "db_error", readErr.message); return; }
    if (!row) { sendError(res, "not_found", "Media item not found"); return; }
    const { ownerId, outcome } = await resolveOwnerLoudly("post_media");
    if (outcome === "lookup_failed") { sendError(res, "degraded_unavailable", "The media owner could not be verified. Nothing was changed."); return; }
    if (!ownerId || ownerId !== row.user_id) { sendError(res, "conflict", "This media needs an ownership review before removal."); return; }
    const { data: withdrawn, error: withdrawalError } = await sc.rpc("withdraw_postcard_media", {
      p_actor: userId, p_post: row.post_id, p_media: id, p_expected_moderation: row.moderation_status,
      p_admin_reason: reason?.trim() || "Administrator removed media", p_report_id: link.reportId,
    });
    if (withdrawalError) { sendError(res, "db_error", "Media withdrawal and its audit could not be confirmed."); return; }
    if (withdrawn !== true) { sendError(res, "conflict", "The media or report changed. Refresh before trying again."); return; }
    // The same transaction retains the source, audits the admin and retires any
    // uniquely owned canonical asset. Shared canonical assets remain shared.
    const { data: retained, error: retainedError } = await sc.from("post_media")
      .select("post_id,user_id,deleted_at,recovery_snapshot").eq("id", id).maybeSingle();
    if (retainedError || !retained?.deleted_at || !retained.recovery_snapshot || typeof retained.recovery_snapshot !== "object") {
      sendError(res, "db_error", "Withdrawal committed, but its retained state could not be confirmed. Refresh before retrying."); return;
    }
    const postcardDel = await syncPostcardAfterModeration(sc, { postId: retained.post_id, ownerUserId: retained.user_id, before: retained.recovery_snapshot, after: null }, req);
    res.json({ ok: true, id, action, target, deleted: true, retained: true, objectsRemoved: 0, audit: "recorded", postcard: postcardDel });
    return;

  } else if (target === "post_media") { if (await refusedOwnContent(req, res, sc, userId, "post_media", id)) return;
    const newStatus =
      action === "approve" ? "approved" :
      action === "reject"  ? "rejected" :
      "flagged";
    const priorPm = await readPostMediaBeforeModeration(sc, id); // census-media §37.9: the file as it was, so a decision that changes whether it counts re-runs the postcard step
    let { data: updated, error } = await withPriorModerationStatus(priorPm, sc // census-media §37.10 item 4: a compare-and-set on the status the read above saw (was: const { data: updated, error } = await sc)
      .from("post_media")
      .update({ moderation_status: newStatus })
      .eq("id", id))
      .select("id, storage_bucket, storage_path, post_id, user_id"); // census-media §37.9: the post and uploader for the postcard step (was: .select("id, storage_bucket, storage_path");)
    let priorAtWrite = priorPm, casConflict = false; if (priorPm && !error && affectedRows(updated) === 0) ({ updated, error, before: priorAtWrite, conflict: casConflict } = await retryModerationCas(sc, id, newStatus)); // census-media §37.10 item 4: the status moved (or the row went) since the read — read it again and retry, bounded
    if (casConflict) { sendError(res, "conflict", "This file's moderation state kept changing while you decided. Reload it and decide again."); return; } if (error) { sendError(res, "db_error", error.message); return; }
    if (!updated || (updated as any[]).length === 0) {
      res.status(404).json({ error: "not_found", message: "Media item not found" });
      return;
    }
    const pmAfter = (updated as any[])[0] ?? {}; postcardSync = await syncPostcardAfterModeration(sc, { postId: pmAfter.post_id ?? priorPm?.post_id, ownerUserId: pmAfter.user_id ?? priorPm?.user_id, before: priorAtWrite, after: newStatus, recheckMediaId: id }, req); // census-media §37.10 item 4: the before-state the write replaced, and a re-read after the step (was: before: priorPm, after: newStatus) — §37.9: releasing a held file counts it (and may create the passport postcard); holding a counted one uncounts it — the same step /complete runs
    // Audit against the media OWNER (fail-closed), same as the delete branch.
    const { ownerId } = await resolveOwnerLoudly("post_media");
    if (ownerId) {
      const audit = await logModerationAction(
        sc, ownerId, userId, contentActionType, reason ?? null,
        { target: "post_media", target_type: "post_media", target_id: id, ...link.metadata },
      );
      if (!audit.ok) { sendError(res, "db_error", `Audit write failed: ${audit.error}`, { exposeDetail: true }); return; }
      auditOutcome = "recorded";
    }

    // §36 (census-media §20, MD351/MD274): carry the decision to the FILE's
    // canonical record, through the one module that owns the state machine.
    // The legacy post_media value above is unchanged; this is the second store
    // that used to keep serving what the first one had just rejected. Reported,
    // never swallowed — and at error level when a RESTRICTIVE decision failed
    // to land, because that is the two stores disagreeing in the unsafe direction.
    const pm = (updated as any[])[0] ?? {};
    canonicalOutcome = await applyCanonicalModerationDecision(sc, {
      bucket: pm.storage_bucket,
      path: pm.storage_path,
      decision: action === "approve" ? "approve" : action === "reject" ? "reject" : "flag",
    });
    if (action !== "approve" && (canonicalOutcome === "failed" || canonicalOutcome === "conflict")) {
      req.log.error(
        { id, action, canonicalOutcome, adminUserId: userId },
        "admin media moderate: post_media moderated and audited, but the canonical asset did NOT follow — it may still be served from media_assets",
      );
    }

  } else if (target === "hidden_gem") { if (await refusedOwnContent(req, res, sc, userId, "hidden_gems", id)) return;
    // hidden_gems status enum: pending | active | hidden | merged
    const newStatus =
      action === "approve" ? "active" :
      "hidden";

    const { data: updated, error } = await sc
      .from("hidden_gems")
      .update({ status: newStatus })
      .eq("id", id).neq("status", "merged") // it lives on in another gem, and the list was from before that
      .select("id");

    if (error) { sendError(res, "db_error", error.message); return; }
    if (!updated || (updated as any[]).length === 0) {
      res.status(404).json({ error: "not_found", message: "Hidden gem not found" });
      return;
    }

    // Audit against the Gem SUBMITTER (fail-closed).
    const { ownerId } = await resolveOwnerLoudly("hidden_gem");
    if (ownerId) {
      const audit = await logModerationAction(
        sc, ownerId, userId, contentActionType, reason ?? null,
        { target: "hidden_gem", target_type: "hidden_gem", target_id: id, ...link.metadata },
      );
      if (!audit.ok) { sendError(res, "db_error", `Audit write failed: ${audit.error}`, { exposeDetail: true }); return; }
      auditOutcome = "recorded";
    }

  } else if (target === "report") { if (await refusedAsOwnReport(req, res, sc, userId, "reports", id)) return;
    // reports status: the one legacy vocabulary (lib/moderationCounts.ts) — open | in_review | resolved | dismissed
    const newStatus =
      action === "approve" ? "resolved" :
      action === "reject"  ? "dismissed" :
      "in_review"; // was "reviewed" — a word no admin screen lists, so a flagged report vanished from every queue

    // Fetch first: the audit row names the reported content's OWNER (which needs
    // target_type/target_id), the status guard needs the current status, and an undo needs the reviewer fields as read.
    const { data: reportRow, error: fetchErr } = await sc
      .from("reports")
      .select(LEGACY_REPORT_CLOSE_READ)
      .eq("id", id)
      .maybeSingle();

    if (fetchErr) { sendError(res, "db_error", fetchErr.message); return; }
    if (!reportRow) { res.status(404).json({ error: "not_found", message: "Report not found" }); return; }

    // Status guard: only an UNRESOLVED report (open / in_review) moves. Without this
    // a resolved report could be flipped back to 'in_review' (or re-resolved),
    // rewriting a closed decision with no trace.
    const currentStatus = (reportRow as any).status as string;
    if (!(UNRESOLVED_REPORT_STATUSES as readonly string[]).includes(currentStatus)) {
      sendError(res, "conflict", `Report is already ${currentStatus}; it cannot be re-moderated`);
      return;
    }

    // CLAIM the report, THEN audit it against the reported content's OWNER, then
    // undo the claim if the audit row cannot be written (lib/legacyReportClose.ts) —
    // the order routes/admin.ts's report resolve/dismiss now use too.
    const reportActionType =
      action === "approve" ? "report_resolved" :
      action === "reject"  ? "report_dismissed" :
      "report_reviewed";
    // WHY CLAIM FIRST (wave 5, 2026-10-18): this used to write the audit row and
    // THEN the guarded update, so a report someone closed between the read and the
    // write answered 409 having already recorded an action that never happened (the
    // 409 said so: "its audit row was already written"). Now a report that moved
    // first is a 409 with NOTHING written; a failed audit restores the report to the
    // status and reviewer it held when read; and a failed restore says the report
    // reads moved with no audit row, so a human can fix it.
    const moveR = await moveLegacyReport(sc, req, reportRow as any, {
      to:          newStatus,
      adminUserId: userId,
      notes:       reason ?? null,
      actionType:  reportActionType,
      now,
    });
    if (moveR.outcome === "conflict") { sendError(res, "conflict", moveR.message); return; }
    if (moveR.outcome === "failed") { sendError(res, "db_error", moveR.message, { exposeDetail: true }); return; }
    auditOutcome = moveR.audit;

    // `auditOutcome` is the claimed report's audit: recorded, or one of
    // auditReportAction's two skips (no accountable owner; owner lookup could
    // not run). A skip is not a failure: the report row itself names its
    // reviewer (reviewed_by / reviewed_at), and the answer says which it was.
    //
    // The claim moves the report out of the status this request READ, and only
    // that one (open or in_review), so the guard above is also held at the
    // write: a concurrent close is never overwritten.
  }

  // `audit` is additive and is the whole point of the change above: an operator
  // who moderates content is told whether the action left an accountable record,
  // instead of getting an unqualified `ok: true` for an action with no audit row.
  res.json({ ok: true, id, action, target, audit: auditOutcome, ...(canonicalOutcome ? { canonical: canonicalOutcome } : {}), ...(postcardSync ? { postcard: postcardSync } : {}), ...(authorTold === undefined ? {} : { notified: authorTold }), ...(postStatus ? { postStatus } : {}) }); // census-media §37.9: `postcard` says whether the decision re-ran the postcard step
}));

export default router;

// ── census-media §37.9: a moderation decision re-runs the postcard step ──────
//
// The post_media branches of POST /admin/media/:id/moderate are the only paths
// that change a post_media row's moderation_status after /complete wrote it
// (MediaModerationService moves media_assets, the canonical store, not
// post_media; the vendor stages decide the /complete value before it is
// written). They now hand the file's before-state and its new status to
// syncPostcardAfterModeration (routes/postcards.ts), which re-runs the one
// postcard step /complete runs when — and only when — the file's countability
// changed. The count rule stays in refreshMediaCounts alone.

/** The post_media row as it was before a decision; null when it could not be read (the step then runs, because a recount converges whatever the prior state). */
async function readPostMediaBeforeModeration(sc: any, id: string): Promise<{ post_id?: string | null; user_id?: string | null; processing_status?: unknown; moderation_status?: unknown; public_url?: unknown } | null> {
  try {
    const { data, error } = await sc.from("post_media").select("post_id, user_id, processing_status, moderation_status, public_url").eq("id", id).maybeSingle();
    return error || !data ? null : (data as any);
  } catch {
    return null;
  }
}
import { syncPostcardAfterModeration, type PostcardModerationSync } from "./postcards.js";

// ── census-media §37.10 item 4: two moderators deciding the same file ────────
//
// The status write is a compare-and-set on the status the before-state read
// saw, so the "did its countability change" decision is made from the state the
// write actually replaced. A write that matches nothing means the status moved
// (or the row went) after the read: the row is read again and the write retried,
// at most MODERATION_CAS_RETRIES more times, then the decision is refused as a
// conflict rather than made from a state nobody can vouch for. The recount's own
// read-then-write window is closed by the step's re-read (routes/postcards.ts).

const MODERATION_CAS_RETRIES = 2;
const MODERATION_UPDATE_RETURNING = "id, storage_bucket, storage_path, post_id, user_id";
type PriorPostMedia = { post_id?: string | null; user_id?: string | null; processing_status?: unknown; moderation_status?: unknown; public_url?: unknown };

/** Narrow an update to the prior status (a null prior status matches IS NULL); with no prior, the update is left as it was. */
function withPriorModerationStatus(prior: PriorPostMedia | null, q: any): any {
  if (!prior) return q;
  return prior.moderation_status == null ? q.is("moderation_status", null) : q.eq("moderation_status", String(prior.moderation_status));
}

/** The row now: `gone` when it no longer exists; `row: null` without `gone` when it could not be read. */
async function readPostMediaStateNow(sc: any, id: string): Promise<{ row: PriorPostMedia | null; gone: boolean }> {
  try {
    const { data, error } = await sc.from("post_media").select("post_id, user_id, processing_status, moderation_status, public_url").eq("id", id).maybeSingle();
    if (error) return { row: null, gone: false };
    return data ? { row: data as PriorPostMedia, gone: false } : { row: null, gone: true };
  } catch {
    return { row: null, gone: false };
  }
}

async function retryModerationCas(
  sc: any,
  id: string,
  newStatus: string,
): Promise<{ updated: any[] | null; error: any; before: PriorPostMedia | null; conflict: boolean }> {
  for (let attempt = 0; attempt < MODERATION_CAS_RETRIES; attempt++) {
    const now = await readPostMediaStateNow(sc, id);
    if (now.gone) return { updated: [], error: null, before: null, conflict: false };
    if (!now.row) {
      // Unreadable: the write goes through unconditionally, as before §37.10,
      // and the postcard step runs from an unknown prior (a recount converges).
      const { data, error } = await sc.from("post_media").update({ moderation_status: newStatus }).eq("id", id).select(MODERATION_UPDATE_RETURNING);
      return { updated: (data as any[] | null) ?? null, error, before: null, conflict: false };
    }
    const { data, error } = await withPriorModerationStatus(now.row, sc.from("post_media").update({ moderation_status: newStatus }).eq("id", id)).select(MODERATION_UPDATE_RETURNING);
    if (error || affectedRows(data) > 0) return { updated: (data as any[] | null) ?? null, error, before: now.row, conflict: false };
  }
  return { updated: [], error: null, before: null, conflict: true };
}

import { isExactObjectPath } from "../lib/mediaUrl.js";

// ── a moderator decides about a post ─────────────────────────────────────────

const POST_DECISION_ATTEMPTS = 3;

type Decided =
  | { ok: true; was: PostState; is: PostState }
  | { ok: false; code: "not_found" | "conflict" | "db_error" | "degraded_unavailable"; message: string };

/**
 * Writes what a moderator has decided about a post. When a post goes out, and whether
 * it does, stays its author's choice: an approval gives a post under review the state
 * back that it had, and leaves every other post as it is.
 *
 * The write names the state that it replaces. The author may cancel, or the publisher
 * send the post out, while the moderator presses: then it is looked at again. A postcard
 * that is discarded keeps its `post_status`, so the write names its `status` as well.
 */
async function decideAboutPost(sc: any, id: string, action: "approve" | "reject" | "flag"): Promise<Decided> {
  for (let attempt = 0; attempt < POST_DECISION_ATTEMPTS; attempt++) {
    const { data: post, error: unread } = await sc.from("posts")
      .select(`id, status, post_status, ${BEFORE_REVIEW_COLUMNS}`).eq("id", id).maybeSingle();
    if (unread) return { ok: false, code: "db_error", message: unread.message };
    if (!post) return { ok: false, code: "not_found", message: "Post not found" };
    if (post.postcard_draft_state === "cancelled") return { ok: false, code: "conflict", message: "The author has discarded this postcard, so there is nothing to decide. Nothing was changed." };
    if (post.status === "deleted") return { ok: false, code: "conflict", message: "This post has been deleted, so there is nothing to decide." };
    const was = post.post_status as PostState;
    let is: PostState = was;
    if (action !== "approve") is = UNDER_REVIEW[action];
    else if (was === "canceled") return { ok: false, code: "conflict", message: "The author has cancelled this post, so it was not published. Nothing was changed." };
    else if (isUnderReview(was)) {
      const before = await stateBeforeReview(sc, id, post);
      if (!before.ok) return { ok: false, code: "db_error", message: before.message };
      is = before.state;
    }
    // Until 2026-12-26 "hide" from a report wrote what "Archive" writes. Such a post is let out of there too.
    const hidden = action === "approve" && await hiddenByModerator(sc, post);
    if (hidden === "unreadable") return { ok: false, code: "degraded_unavailable", message: "Who hid this post could not be read. Nothing was changed. Please try again." };
    const { data: written, error } = await sc.from("posts").update({ post_status: is, ...draftColumns(post, is), ...(hidden ? { status: "active" } : {}) }).eq("id", id).eq("post_status", was).eq("status", post.status).select("id");
    if (error) return { ok: false, code: "db_error", message: error.message };
    if (affectedRows(written) > 0) return { ok: true, was, is };
  }
  return { ok: false, code: "conflict", message: "This post kept changing while you decided. Reload it and decide again." };
}

// ── GET /admin/media/posts-in-review ──────────────────────────────────────────
// Posts that nobody but their author sees until a moderator decides: held by the
// server (the fourth at one place within a day, routes/posts.ts) or flagged by a
// moderator. Until 2026-12-26 they were only counted, so nobody could decide about
// them. The oldest first. At the end, so that no cited line above moves.

router.get("/admin/media/posts-in-review", asyncHandler(async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const { page, limit, offset } = parsePagination(req.query);
  const { data, error, count } = await sc
    .from("posts")
    .select("id, author_id, content, visibility, created_at", { count: "exact" })
    .eq("status", "active").eq("post_status", "pending_safety_review").neq("author_id", admin.userId) // a colleague decides about their own
    .order("created_at", { ascending: true })
    .range(offset, offset + limit - 1);
  if (error) { sendError(res, "db_error", error.message); return; }
  const total = exactListCount(count, data, offset);
  if (total === null) { sendError(res, "db_error", listTotalRefusal("posts under review"), { exposeDetail: true }); return; }

  const posts = data as { id: string }[], ids = posts.map((post) => post.id);
  const none = { data: [] as any[], error: null };
  const [flags, media] = ids.length === 0 ? [none, none] : await Promise.all([
    sc.from("moderation_actions").select("reason, metadata, created_at").eq("action_type", "content_flagged").in("metadata->>target_id", ids).order("created_at", { ascending: false }),
    sc.from("post_media").select("post_id, media_type, public_url, thumbnail_url").in("post_id", ids).eq("sort_order", 0),
  ]);
  // Without them the list would say "held by the server" and "no media" of posts that a moderator flagged, or that have some.
  if (flags.error || media.error) { sendError(res, "db_error", `Why the posts are held, or their media, could not be read: ${(flags.error ?? media.error)!.message}. Retry.`, { exposeDetail: true }); return; }
  res.json({
    items: posts.map((post) => {
      const flag = (flags.data ?? []).find((one: any) => one.metadata?.target_id === post.id);
      const { post_id: _post, ...primaryMedia } = (media.data ?? []).find((one: any) => one.post_id === post.id) ?? { post_id: null };
      return { ...post, heldBy: flag ? "moderator" : "server", reason: flag?.reason ?? null, primaryMedia: _post ? primaryMedia : null };
    }),
    pagination: { page, limit, total, hasMore: total > offset + limit },
  });
}));
