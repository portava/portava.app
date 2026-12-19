/**
 * mediaAssets — the canonical media layer (spec §9) + the display-media
 * priority resolver (spec §4).
 *
 * media_assets is the single source of truth for an uploaded file's metadata,
 * processing state, and provenance; media_attachments links one asset to any
 * entity without duplicating metadata. Writes here are DUAL-WRITE, flag-gated
 * (`media_canonical_enabled`) and fail-soft: legacy bare-URL columns keep
 * working untouched; when the flag is off (or an insert fails) callers proceed
 * exactly as before. The idempotent backfill script
 * (scripts/backfill-media-assets.ts) links pre-existing media.
 *
 * THE FLAG IS NOT OFF. MEASURED 2026-09-07 (do not infer this from 0191's seed): [SUPERSEDED. Re-measured read-only 2026-09-26: production reads FALSE (set 2026-09-25 15:39 UTC) and 2470's four columns are present, so the writer is off BY THE FLAG, not refused by the schema; census-media §23.2. The 09-07 text below is kept as the record it was.]
 *
 *   travel-buddy  ajrurzioarfkagpuxfnb  (production)  media_canonical_enabled = TRUE
 *   portava-ci    hwokxgbmezheskbzskfr  (CI)          NO ROW AT ALL -> false
 *
 * 0191 seeds it FALSE and 2250's postcondition asserts it is FALSE, so every
 * comment in this tree that calls the canonical layer "dark" is reading the
 * migration, not the database. In production it is lit — and has been writing
 * nothing anyway since 2026-08-16, because the payload names three columns that
 * database does not have — captured_at, provenance, intelligence_eligibility;
 * see CANONICAL_ASSET_COLUMNS_ADDED_BY_2250, which lists all four that
 * migration 2250 adds (location_visibility is never sent by this writer).
 *
 * The dead writer is not only an empty table. `routes/sharedMoments.ts:230`
 * GATES a contribution on `media_assets` having a row the caller owns
 * ("You can only contribute your own media"), so with the writer dead that
 * request path cannot succeed for any media uploaded since 2026-08-16.
 *
 * Consequence for anyone editing this file: a change here is NOT dark in
 * production. Gate it.
 *
 * THE GUARD (2026-09-07). `lib/media/mediaSchemaCapability` probes the target
 * database for the 2250 columns before the writer builds a payload. Missing or
 * unverifiable ⇒ the write path is REFUSED at error level with NO attempt
 * (`outcome: "refused_schema"`), instead of an attempt that PostgREST rejects
 * and nobody sees. The flag is not read differently and is not changed here;
 * the guard makes the pending owner decision (apply 2250 / flip the flag) safe
 * in the meantime.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isFlagEnabled } from "./featureFlags.js";
import { logger } from "./logger.js";
import { appStorageUrlInfo } from "./mediaUrl.js"; import { classifyMemoryMediaUrl } from "../services/memory/memoryMediaOrigin.js";
import { exifFactsFrom } from "./exifFacts.js";
import {
  initProvenance,
  appendEdit,
  normalizeProvenance,
  computeIntelligenceEligibility,
  type AppendEditOptions, type MediaSourceType, MEDIA_SOURCE_UNDECLARED,
} from "./media/mediaEvidenceEligibility.js";
import {
  probeCanonicalAssetSchema,
  markCanonicalSchemaMissing,
  isMissingColumnError,
  type CanonicalSchemaState,
} from "./media/mediaSchemaCapability.js";

// ── Capture time (§6 / Wall §16 "two clocks") ────────────────────────────────

/**
 * `media_assets.captured_at` existed, `RecordAssetInput.capturedAt` existed, the
 * provenance + evidence-eligibility computation read it, and the Wall's §16
 * `experienceAt` producer (`loadCapturedAtByEntity`) joined to it — but NO
 * production caller ever supplied a non-null value. Both `recordMediaAsset`
 * call sites omitted the field, so the column had no writer, `experienceAt`
 * could never differ from `publishedAt`, and every consumer took the
 * `?? publishedAt` fallback forever.
 *
 * This is that writer. The upload route already holds the raw bytes and already
 * parses their EXIF — `lib/exifFacts` is the presence-and-count parser behind
 * `audit:storage-exif`, and it reads DateTimeOriginal/OffsetTimeOriginal while
 * deliberately never being able to produce a coordinate. Capture time is read
 * from the RAW buffer, before `processImage` strips the metadata.
 *
 * PLAUSIBILITY IS ENFORCED, NOT ASSUMED. A camera with a dead clock, a
 * hand-edited tag, or a container we mis-parse can all yield a date decades out.
 * A `captured_at` that is wrong is worse than one that is absent: it feeds
 * evidence eligibility and would put a Wall object on the wrong day. So a value
 * outside [EARLIEST_PLAUSIBLE_CAPTURE, now + CAPTURE_CLOCK_SKEW_MS] is discarded
 * and the column stays null — the honest "unknown".
 */
export const EARLIEST_PLAUSIBLE_CAPTURE_ISO = "1990-01-01T00:00:00.000Z";

/**
 * How far ahead of the server clock a capture time may sit before it is
 * rejected. Keep the established 24-hour device-clock tolerance. EXIF dates
 * require an explicit original offset and are converted to UTC before this
 * check; missing timezone is unknown, never the server or device timezone.
 * This bound tolerates clock skew without admitting a wrong-decade date.
 */
export const CAPTURE_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

/**
 * Extract a plausible capture instant from an uploaded image's raw bytes.
 * Returns an ISO string, or null when there is no EXIF, the container is one
 * exifFacts does not scan, or the value fails the plausibility window.
 *
 * Never throws: a capture time is an enrichment, and an upload must never fail
 * because its metadata was odd.
 */
export function capturedAtFromImageBytes(
  buf: Buffer,
  now: Date = new Date(),
): string | null {
  try {
    const facts = exifFactsFrom(buf);
    const raw = facts?.captureTs;
    if (!raw) return null;
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return null;
    if (ms < Date.parse(EARLIEST_PLAUSIBLE_CAPTURE_ISO)) return null;
    if (ms > now.getTime() + CAPTURE_CLOCK_SKEW_MS) return null;
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

// ── Canonical asset writes (dual-write, fail-soft) ────────────────────────────

export interface RecordAssetInput {
  ownerUserId: string;
  storageBucket: string;
  storagePath: string;
  publicUrl: string;
  mediaType: "image" | "video";
  mimeType: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  thumbnailPath?: string | null;
  thumbnailUrl?: string | null;
  /** §6 source, or MEDIA_SOURCE_UNDECLARED where the spec does not settle it. Every production call states it (census-media §35, MD37; src/test/mediaAssetSourceDeclared.test.ts). */
  sourceType?: MediaSourceType;
  durationMs?: number | null;
  processingStatus?: string;
  /** Operation retries must never overwrite the canonical receipt. */
  preserveExisting?: boolean;
  /** §6 capturedAt (may precede uploadedAt); feeds provenance + eligibility. */
  capturedAt?: string | null;
  /** True when the asset carries a trustworthy location binding (§10). */
  hasLocation?: boolean; /** census-media §37.8 (MD269): `limited` = born HELD, set only while the §36 stage (3356) is on. Absent ⇒ the column default, and the insert payload is byte-identical to before. */ moderationStatus?: "limited";
}

// ── Schema skew: the §6 columns that are NOT everywhere ──────────────────────

/**
 * The `media_assets` columns added by migration **2250**
 * (`2250_media_asset_canonical_model.sql`), and by nothing before it.
 *
 * WHY THIS LIST EXISTS — MEASURED, NOT ASSUMED
 * ============================================
 * Read on 2026-09-07 from `information_schema.columns` in BOTH databases:
 *
 *   portava-ci   hwokxgbmezheskbzskfr   27 columns — 2250 APPLIED
 *   travel-buddy ajrurzioarfkagpuxfnb   23 columns — 2250 NOT APPLIED
 *     (`supabase_migrations.schema_migrations` has 2260, 2261, 2270-2272 and
 *      no 2250; the four columns below are simply absent.)
 *
 * `recordMediaAsset` sends `captured_at`, `provenance` and
 * `intelligence_eligibility` in EVERY upsert. PostgREST rejects the WHOLE
 * statement when one column is unknown (PGRST204, "Could not find the '…'
 * column of 'media_assets' in the schema cache"), the `if (error) return null`
 * below swallowed it, and every caller does `void recordMediaAsset(...)`.
 *
 * So the canonical write has been a SILENT TOTAL LOSS in production — not
 * because the flag is off (it is ON there: `feature_flags.media_canonical_enabled
 * = true`), but because the payload names columns the target database lacks.
 * The row counts show exactly that shape: 8 assets written 2026-07-25 →
 * 2026-08-16, then nothing.
 *
 * THE WRITE IS NOT THE ONLY CASUALTY. Four other code paths name those same
 * columns and are therefore also broken wherever 2250 is missing, three of them
 * silently:
 *
 *   • `services/intel/PresenceVerifier.checkReceipt` selects `provenance,
 *     captured_at` and THROWS on the error — the only one that is loud;
 *   • `lib/media/mediaEvidenceLink` selects `provenance, captured_at` and
 *     returns false on error, so §35 evidence can never be confirmed;
 *   • `services/wall/WallCandidateLoaders` joins `media_assets(captured_at)`
 *     for the §16 experienceAt clock;
 *   • `scripts/backfill-media-assets.ts` writes `moderation_status='active'`,
 *     a value the pre-2250 CHECK rejects outright.
 *
 * The real repair is to apply 2250. This constant exists so that a database
 * that has NOT had it applied yet degrades to a recorded row instead of to
 * nothing — and so that the failure is never silent again.
 */
export const CANONICAL_ASSET_COLUMNS_ADDED_BY_2250 = [
  "captured_at",
  "location_visibility",
  "provenance",
  "intelligence_eligibility",
] as const;

/**
 * `isMissingColumnError` lives with the schema-capability guard now
 * (`lib/media/mediaSchemaCapability`); re-exported so existing importers and
 * tests keep their path.
 */
export { isMissingColumnError };

/** What a canonical asset write actually did. */
export type CanonicalWriteOutcome =
  /** The full §6 payload was accepted. */
  | "written"
  /** Accepted only after dropping the columns this database lacks. */
  | "written_degraded"
  /** `media_canonical_enabled` is off — no DB contact beyond the flag read. */
  | "skipped_flag_off"
  /**
   * The schema-capability guard refused to enter the write path: this database
   * does not carry the migration-2250 columns the payload names (or that could
   * not be established). NO write was attempted. `schemaState` says which.
   */
  | "refused_schema"
  /** The write did not land. `errorCode` says why. */
  | "failed";

export interface RecordAssetResult {
  /** The media_assets id, or null when nothing was written. */
  assetId: string | null;
  assetVersion?: number | null;
  reused?: boolean;
  moderationStatus?: string;
  outcome: CanonicalWriteOutcome;
  /**
   * §6 columns dropped to make the write land. Non-empty ONLY for
   * `written_degraded`; those fields are NOT recorded on the row and a later
   * pass (after 2250 is applied) must fill them in.
   */
  droppedColumns: string[];
  /** The error code that ended a failed attempt, when the driver supplied one. */
  errorCode: string | null;
  /**
   * The schema-capability verdict this call ran under. `present` for every
   * outcome that reached an upsert; `missing` / `unknown` only with
   * `refused_schema` or a degraded write. Null when the flag was off (no probe).
   */
  schemaState: CanonicalSchemaState | null;
}

/**
 * Insert a media_assets row. Returns the asset id, or null when the flag is
 * off / insert fails (callers continue on the legacy path). Idempotent on
 * (storage_bucket, storage_path).
 *
 * Thin wrapper over `recordMediaAssetDetailed` — the signature and the
 * fire-and-forget contract of the two call sites (`routes/posts.ts:256` and
 * `recordEntityMedia` below) are unchanged.
 */
export async function recordMediaAsset(
  sc: SupabaseClient,
  input: RecordAssetInput,
): Promise<string | null> {
  return (await recordMediaAssetDetailed(sc, input)).assetId;
}

/**
 * recordMediaAssetDetailed — the canonical §6 asset write, with its outcome
 * made legible.
 *
 * THREE THINGS, IN ORDER:
 *
 * 0. THE SCHEMA-CAPABILITY GUARD RUNS FIRST (`lib/media/mediaSchemaCapability`).
 *    If the database behind `sc` lacks — or cannot be shown to have — the
 *    migration-2250 columns this payload names, the write path is REFUSED
 *    before any payload is built: `outcome: "refused_schema"`, an error-level
 *    log, zero upserts. This is the fail-closed guard for the pending owner
 *    decision on `media_canonical_enabled`: while it is TRUE against a
 *    database without 2250, the writer cannot silently lose anything, because
 *    it never runs. Only `media_canonical_schema_fallback_enabled` (below)
 *    turns a `missing` verdict into a degraded write instead of a refusal.
 *
 * 1. THE FAILURE IS NO LONGER SILENT. When the flag is ON and the upsert is
 *    rejected, that is logged at warn. No data changes; nothing a user sees
 *    changes. This is the whole reason a three-week production outage of the
 *    canonical layer was invisible.
 *
 * 2. A MISSING-COLUMN REJECTION CAN DEGRADE INSTEAD OF VANISHING — but ONLY
 *    when `media_canonical_schema_fallback_enabled` is deliberately turned on.
 *    That flag is seeded FALSE by migration 2336 (applied to portava-ci
 *    2026-09-07; NOT applied to production, where the row is simply absent and
 *    `isFlagEnabled` returns false for a missing row either way). So the branch
 *    is unreachable in both databases as they stand. WITHOUT the flag,
 *    behaviour is byte-identical to before: return null, write nothing.
 *
 * WHY THE DEGRADED WRITE IS GATED AT ALL. `media_canonical_enabled` is TRUE in
 * production, so an ungated repair here would start writing media_assets rows
 * in production the moment it deployed — and `media_assets` IS on user-facing
 * read paths. Three of them, none of which a `from("media_assets")` grep finds
 * in full:
 *
 *   • `services/wall/WallCandidateLoaders.loadQuickMediaItems` — the §18
 *     Stories / Quick Media row, selecting assets from the last 24 h;
 *   • `services/media/MediaProjectionService` line ~746 —
 *     `countOwned(sc, "media_assets", "owner_user_id", viewerId)`, the §30
 *     My World "Uploads" bucket count. That one reaches `.from(table)` through
 *     a VARIABLE, exactly the blind spot `src/scripts/checkWriterlessReads.ts`
 *     warns about;
 *   • `lib/mediaAccess.ts:238` — owner attribution before the bytes are served,
 *     i.e. an authorization input, not a display one.
 *
 * Repairing the writer without a switch would move all three as a side effect
 * of a bug fix. It gets its own switch.
 *
 * The retry drops ALL of CANONICAL_ASSET_COLUMNS_ADDED_BY_2250, not just the
 * one PostgREST named: PostgREST reports the first unknown column only, so
 * removing them one at a time would cost one round trip per column and leave
 * the same total loss in between.
 */
export async function recordMediaAssetDetailed(
  sc: SupabaseClient,
  input: RecordAssetInput,
  options: { allowSchemaFallback?: boolean } = {},
): Promise<RecordAssetResult> {
  const NONE: RecordAssetResult = {
    assetId: null,
    outcome: "skipped_flag_off",
    droppedColumns: [],
    errorCode: null,
    schemaState: null,
  };
  try {
    if (!(await isFlagEnabled(sc, "media_canonical_enabled"))) return NONE;

    // ── The schema-capability guard (fail-closed) ─────────────────────────────
    // Before any payload is built: can this database take the columns the
    // payload names? `present` → proceed. `missing` / `unknown` → REFUSE, at
    // error level, before a single write — unless the operator has deliberately
    // enabled the degraded write, in which case the 2250 columns are dropped
    // up front instead of after a rejected round trip.
    const schema = await probeCanonicalAssetSchema(sc);
    let degradeUpFront = false;
    if (schema.state !== "present") {
      const fallbackOn = options.allowSchemaFallback !== false && await isFlagEnabled(sc, "media_canonical_schema_fallback_enabled");
      if (!(schema.state === "missing" && fallbackOn)) {
        logger.error(
          {
            schemaState: schema.state,
            missingColumns: schema.missingColumns,
            errorCode: schema.errorCode,
            bucket: input.storageBucket,
            path: input.storagePath,
          },
          "media_assets canonical write REFUSED — schema-capability guard: migration 2250 columns " +
            (schema.state === "missing" ? "are absent from this database" : "could not be verified") +
            "; nothing was written. Apply 2250 (or set media_canonical_enabled=false) — see lib/media/mediaSchemaCapability",
        );
        return {
          assetId: null,
          outcome: "refused_schema",
          droppedColumns: [],
          errorCode: schema.errorCode,
          schemaState: schema.state,
        };
      }
      degradeUpFront = true;
    }

    // §35/§10: record provenance (source + empty edit lineage) and compute the
    // evidence-eligibility verdict at write time. Fresh uploads have no edits,
    // so eligibility is driven purely by source + capture. This is a PURE
    // computation; it runs only on the flag-on write path.
    const provenance = initProvenance({
      sourceType: input.sourceType ?? MEDIA_SOURCE_UNDECLARED,
      capturedAt: input.capturedAt ?? null,
      hasLocation: input.hasLocation ?? false,
    });
    const intelligenceEligibility = computeIntelligenceEligibility({
      sourceType: provenance.sourceType,
      capturedAt: provenance.capturedAt,
      editHistory: provenance.editHistory,
      hasLocation: provenance.hasLocation,
    });

    const row: Record<string, unknown> = {
      owner_user_id: input.ownerUserId,
      uploader_user_id: input.ownerUserId,
      storage_bucket: input.storageBucket,
      storage_path: input.storagePath,
      public_url: input.publicUrl,
      media_type: input.mediaType,
      mime_type: input.mimeType,
      size_bytes: input.sizeBytes,
      width: input.width ?? null,
      height: input.height ?? null,
      ...(typeof input.durationMs === "number" && Number.isSafeInteger(input.durationMs) && input.durationMs > 0 && input.durationMs <= 2147483647 ? { duration_ms: input.durationMs } : {}),
      thumbnail_path: input.thumbnailPath ?? null,
      thumbnail_url: input.thumbnailUrl ?? null,
      source_type: input.sourceType ?? MEDIA_SOURCE_UNDECLARED,
      captured_at: input.capturedAt ?? null,
      provenance,
      intelligence_eligibility: intelligenceEligibility, ...(input.moderationStatus ? { moderation_status: input.moderationStatus } : {}), // §37.8: one write, born held; no key at all when absent
      // Default to 'processing' (not 'ready') when dimensions are absent —
      // a video upload has null width/height at upload time, and the DB
      // constraint (2089) rejects ready rows with null dimensions. Callers
      // that have already resolved dimensions can pass processingStatus
      // explicitly to override.
      processing_status:
        input.processingStatus ??
        (input.width != null && input.height != null ? "ready" : "processing"),
    };

    if (degradeUpFront) {
      return writeDegraded(sc, row, input, schema.state);
    }

    const first = await upsertAssetRow(sc, row, input);
    if (!first.error) {
      return { assetId: first.id, assetVersion: first.version, ...(first.reused ? { reused: true, moderationStatus: first.moderationStatus } : {}), outcome: "written", droppedColumns: [], errorCode: null, schemaState: "present" };
    }

    const errorCode = String((first.error as any)?.code ?? "") || null;
    const missingColumn = isMissingColumnError(first.error);

    // (1) Never silent again.
    logger.warn(
      {
        err: first.error,
        bucket: input.storageBucket,
        path: input.storagePath,
        missingColumn,
      },
      "media_assets upsert rejected — canonical asset NOT recorded",
    );

    if (!missingColumn) {
      return { assetId: null, outcome: "failed", droppedColumns: [], errorCode, schemaState: "present" };
    }

    // The probe said present and the write said otherwise (PostgREST's schema
    // cache can lag a DDL). Flip the memo so the NEXT call is refused up front,
    // and say so at error level — this is the exact shape of the three-week loss.
    markCanonicalSchemaMissing(sc, first.error);
    logger.error(
      { err: first.error, bucket: input.storageBucket, path: input.storagePath },
      "media_assets rejected a migration-2250 column AFTER the schema probe passed — memo flipped to missing; subsequent writes are refused until the probe succeeds again",
    );

    // (2) Degraded write — deliberately switched on, or not at all.
    if (options.allowSchemaFallback === false || !(await isFlagEnabled(sc, "media_canonical_schema_fallback_enabled"))) {
      return { assetId: null, outcome: "failed", droppedColumns: [], errorCode, schemaState: "missing" };
    }
    return writeDegraded(sc, row, input, "missing");
  } catch (err) {
    logger.warn({ err }, "media_assets upsert threw — canonical asset NOT recorded");
    return { assetId: null, outcome: "failed", droppedColumns: [], errorCode: null, schemaState: null };
  }
}

/**
 * The degraded write: the 2250 columns removed from `row`, ONE attempt.
 * Reached only when `media_canonical_schema_fallback_enabled` is on. Drops ALL
 * of CANONICAL_ASSET_COLUMNS_ADDED_BY_2250, not just the one PostgREST named:
 * PostgREST reports the first unknown column only, so removing them one at a
 * time would cost one round trip per column and leave the same total loss in
 * between.
 */
async function writeDegraded(
  sc: SupabaseClient,
  row: Record<string, unknown>,
  input: RecordAssetInput,
  schemaState: CanonicalSchemaState,
): Promise<RecordAssetResult> {
  const dropped: string[] = []; if ("moderation_status" in row) { delete row.moderation_status; dropped.push("moderation_status"); } // §37.8: a pre-2250 CHECK admits no §36 hold, and MediaModerationService refuses that schema too
  for (const col of CANONICAL_ASSET_COLUMNS_ADDED_BY_2250) {
    if (col in row) {
      delete row[col];
      dropped.push(col);
    }
  }
  const second = await upsertAssetRow(sc, row, input);
  if (second.error) {
    logger.warn(
      { err: second.error, bucket: input.storageBucket, path: input.storagePath },
      "media_assets degraded upsert also rejected — canonical asset NOT recorded",
    );
    return {
      assetId: null,
      outcome: "failed",
      droppedColumns: [],
      errorCode: String((second.error as any)?.code ?? "") || null,
      schemaState,
    };
  }
  logger.warn(
    { bucket: input.storageBucket, path: input.storagePath, dropped },
    "media_assets recorded WITHOUT its §6 columns — apply migration 2250 to this database",
  );
  return {
    assetId: second.id,
    assetVersion: second.version, ...(second.reused ? { reused: true, moderationStatus: second.moderationStatus } : {}),
    outcome: "written_degraded",
    droppedColumns: dropped,
    errorCode: null,
    schemaState,
  };
}

/** One canonical write attempt; operation retries use ON CONFLICT DO NOTHING. */
async function upsertAssetRow(
  sc: SupabaseClient,
  row: Record<string, unknown>,
  input: RecordAssetInput,
): Promise<{ id: string | null; version?: number | null; reused?: boolean; moderationStatus?: string; error: unknown }> {
  try {
    const query = sc.from("media_assets")
      .upsert(row, { onConflict: "storage_bucket,storage_path", ...(input.preserveExisting ? { ignoreDuplicates: true } : {}) })
      .select("id, version");
    const { data, error } = input.preserveExisting ? await query.maybeSingle() : await query.single();
    if (error) return { id: null, error };
    if (!data && input.preserveExisting) return readExistingAssetReceipt(sc, input);
    const version: unknown = (data as any)?.version;
    return { id: ((data as any)?.id ?? null) as string | null, version: typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : null, error: null };
  } catch (error) {
    return { id: null, error };
  }
}

// ── Post-transcode status transition ─────────────────────────────────────────

export interface CompleteTranscodeInput {
  /** Required: server-measured pixel dimensions from the transcoder output. */
  width: number;
  height: number;
  thumbnailPath?: string | null;
  thumbnailUrl?: string | null;
  /** Transcoder-reported duration in seconds; stored as duration_ms (×1000). */
  durationSeconds?: number | null;
}

/**
 * Transition a media_assets row from 'processing' → 'ready' after a video
 * transcode (or any async processing step) completes.
 *
 * Width and height are REQUIRED — the DB constraint added in migration 2089
 * rejects ready rows with null dimensions.  We enforce that here so the caller
 * gets a clear Error rather than a cryptic DB constraint violation.
 *
 * Fail-soft: returns false on a Supabase error so the caller can log and
 * schedule a retry rather than crashing.  The row stays in 'processing' and
 * can be re-attempted by the worker or an admin sweep.
 *
 * @throws {Error} when width or height is not supplied (programming mistake —
 *   the caller MUST measure dimensions before calling this function).
 */
export async function completeVideoTranscode(
  sc: SupabaseClient,
  assetId: string,
  input: CompleteTranscodeInput,
): Promise<boolean> {
  // Hard guard — never write a ready+null-dimension row.  The DB constraint
  // would catch it anyway, but surfacing it here gives callers a clear stack
  // trace rather than an opaque PGRST204 from deep inside Supabase.
  if (input.width == null || input.height == null) {
    throw new Error(
      `completeVideoTranscode: width and height are required to mark asset ${assetId} as ready`,
    );
  }
  try {
    const { error } = await sc
      .from("media_assets")
      .update({
        processing_status: "ready",
        width: input.width,
        height: input.height,
        thumbnail_path: input.thumbnailPath ?? null,
        thumbnail_url: input.thumbnailUrl ?? null,
        // media_assets models duration as duration_ms (INTEGER, migration
        // 0191) — there is no duration_seconds column here. The transcoder
        // reports seconds (often fractional), so convert to whole ms.
        duration_ms:
          input.durationSeconds != null
            ? Math.round(input.durationSeconds * 1000)
            : null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", assetId);
    return !error;
  } catch {
    return false;
  }
}

// ── §35 evidence contract re-export (canonical entry point) ──────────────────
// The media→intel evidence seam (later phase) calls isEvidenceEligible as the
// single gate. Re-exported here so the canonical media layer is its home; the
// pure classifier lives in ./media/mediaEvidenceEligibility.ts.
export {
  isEvidenceEligible,
  evaluateEvidenceEligibility,
  computeIntelligenceEligibility,
  classifyEdit,
  appendEdit,
  initProvenance,
  type IntelligenceEligibility,
  type MediaProvenance,
  type EditLineageEntry,
  type EditClass,
} from "./media/mediaEvidenceEligibility.js";

// ── §35 Evidence-safe edit lineage (write-side hook) ─────────────────────────

export interface RecordMediaEditResult {
  /** Whether the lineage/eligibility update was persisted. */
  recorded: boolean;
  /** The recomputed live-evidence verdict after this edit. */
  evidenceEligible: boolean; /** §6 version: a concurrent writer won the compare-and-set, NOTHING was written — re-read and retry (recordMediaEditWithRetry). */ conflict?: boolean;
}

/**
 * recordMediaEdit — append one §35 edit to an asset's provenance lineage and
 * recompute its §10 intelligence_eligibility.
 *
 * This is the write-side hook for a media edit flow. There is NO media
 * crop/edit endpoint today, so nothing calls this yet — it is built additively
 * so that ANY future edit (crop, brightness, generative fill, …) records its
 * lineage through one choke-point that keeps the evidence gate honest:
 *   - a crop/brightness/rotate edit keeps the asset evidence-eligible;
 *   - a generative alteration (or an unclassified edit) flips it to
 *     social-only, NOT live evidence — fail-closed.
 *
 * Lineage is APPENDED, never overwritten: the prior history is read and the new
 * entry is added to the end. GATED + fail-soft: returns null when the flag is
 * off (dark) or the asset can't be read; returns {recorded:false,...} when the
 * update itself errors (the eligibility was still computed).
 */
export async function recordMediaEdit(
  sc: SupabaseClient,
  assetId: string,
  op: string,
  opts: AppendEditOptions = {},
): Promise<RecordMediaEditResult | null> {
  try {
    if (!(await isFlagEnabled(sc, "media_canonical_enabled"))) return null;

    // Same schema-capability guard as the writer: this reads and writes
    // `provenance` / `captured_at` / `intelligence_eligibility`, all of which
    // migration 2250 adds. On a database without it the select below would be
    // rejected (42703) and `if (error || !data) return null` would hide it.
    const schema = await probeCanonicalAssetSchema(sc);
    if (schema.state !== "present") {
      logger.error(
        { schemaState: schema.state, missingColumns: schema.missingColumns, assetId },
        "media_assets edit lineage REFUSED — schema-capability guard: migration 2250 columns absent or unverified",
      );
      return null;
    }

    const { data, error } = await sc
      .from("media_assets")
      .select("source_type, provenance, captured_at, version")
      .eq("id", assetId)
      .maybeSingle();
    if (error || !data) return null;

    const row = data as {
      source_type?: string | null;
      provenance?: unknown;
      captured_at?: string | null; version?: number | null;
    };
    const current =
      normalizeProvenance(row.provenance) ??
      initProvenance({ sourceType: row.source_type ?? "user", capturedAt: row.captured_at ?? null });

    // Append the edit (pure; prior lineage preserved) and recompute eligibility.
    const nextProvenance = appendEdit(current, op, opts);
    const eligibility = computeIntelligenceEligibility({
      sourceType: nextProvenance.sourceType,
      capturedAt: nextProvenance.capturedAt,
      editHistory: nextProvenance.editHistory,
      hasLocation: nextProvenance.hasLocation, locationBasis: nextProvenance.locationBasis ?? null,
    });
    // §6 `version` (census-media §20, MD38): COMPARE-AND-SET, not last-write-wins.
    // Two concurrent edits used to read the same lineage and the second update
    // silently dropped the first from the §35 record. See casUpdateMediaAsset:
    // the update matches only the version read above and writes the next one.
    const written = await casUpdateMediaAsset(sc, assetId, row.version, {
      provenance: nextProvenance,
      intelligence_eligibility: eligibility,
      updated_at: new Date().toISOString(),
    });
    if (written === "conflict") return { recorded: false, evidenceEligible: eligibility.eligible, conflict: true };
    return { recorded: written === "written", evidenceEligible: eligibility.eligible };
  } catch {
    return null;
  }
}

/** Attach an asset to an entity (idempotent). Fail-soft: returns false on error. */
export async function attachMediaAsset(
  sc: SupabaseClient,
  opts: {
    mediaAssetId: string;
    entityType: string;
    entityId: string;
    position?: number;
    isCover?: boolean;
  },
): Promise<boolean> {
  try {
    const { error } = await sc.from("media_attachments").upsert(
      {
        media_asset_id: opts.mediaAssetId,
        entity_type: opts.entityType,
        entity_id: opts.entityId,
        position: opts.position ?? 0,
        is_cover: opts.isCover ?? false,
      },
      { onConflict: "media_asset_id,entity_type,entity_id" },
    );
    return !error;
  } catch {
    return false;
  }
}

// ── Canonical attachment writes (spec §6.1) ──────────────────────────────────

/**
 * The §6.1 MediaAttachment entityType union: one asset can participate in many
 * product objects without duplicating the underlying file. This is the closed
 * set the canonical attachment layer accepts.
 */
export const ATTACHMENT_ENTITY_TYPES = [
  "post",
  "postcard",
  "memory",
  "trip",
  "place",
  "event",
  "hidden_gem",
  "shared_moment",
  "observation",
] as const;
export type AttachmentEntityType = (typeof ATTACHMENT_ENTITY_TYPES)[number];
const ATTACHMENT_ENTITY_TYPE_SET: ReadonlySet<string> = new Set(ATTACHMENT_ENTITY_TYPES);

export interface RecordAttachmentInput {
  mediaAssetId: string;
  /** Must be one of the §6.1 entityTypes; an unknown value is rejected. */
  entityType: AttachmentEntityType;
  entityId: string;
  position?: number;
  isCover?: boolean;
  visibilityOverride?: string | null;
}

/**
 * recordMediaAttachment — the canonical §6.1 attachment write path (the piece
 * that did not exist: media_attachments had ZERO writer before this).
 *
 * Links one media_assets row to one product entity. Returns the attachment id,
 * or null when:
 *   - the entityType is not a known §6.1 type (REJECTED — no row written), or
 *   - the flag `media_canonical_enabled` is off (dual-write stays dark), or
 *   - the upsert fails (fail-soft — callers proceed on the legacy path).
 *
 * Idempotent on (media_asset_id, entity_type, entity_id): re-running attaches
 * once. The entityType check runs BEFORE the flag read so an unknown type is
 * rejected without any DB contact.
 */
export async function recordMediaAttachment(
  sc: SupabaseClient,
  input: RecordAttachmentInput,
): Promise<string | null> {
  try {
    // Reject an unknown entityType up front — never write an untyped link.
    if (!ATTACHMENT_ENTITY_TYPE_SET.has(input.entityType)) return null;
    if (!(await isFlagEnabled(sc, "media_canonical_enabled"))) return null;

    const row: Record<string, unknown> = {
      media_asset_id: input.mediaAssetId,
      entity_type: input.entityType,
      entity_id: input.entityId,
      position: input.position ?? 0,
      is_cover: input.isCover ?? false,
    };
    if (input.visibilityOverride != null) row.visibility_override = input.visibilityOverride;

    const { data, error } = await sc
      .from("media_attachments")
      .upsert(row, { onConflict: "media_asset_id,entity_type,entity_id" })
      .select("id")
      .single();
    if (error) return null;
    return (data as any)?.id ?? null;
  } catch {
    return null;
  }
}

// ── Dual-write fan-out for per-object media creation (spec §6/§6.1) ───────────

export interface RecordEntityMediaInput {
  ownerUserId: string;
  /** A storage-backed URL (full public URL or bare `<bucket>/<path>`). */
  publicUrl: string;
  entityType: AttachmentEntityType;
  entityId: string;
  position?: number;
  isCover?: boolean;
  /** §6 sourceType, or MEDIA_SOURCE_UNDECLARED where the spec does not settle it. Every production call states it (census-media §35, MD37). */
  sourceType?: MediaSourceType;
}

/**
 * recordEntityMedia — the dual-write fan-out called where a per-object media
 * (postcard / memory / hidden_gem / shared_moment / …) is created. It ensures a
 * canonical media_assets row exists for `publicUrl` and links a
 * media_attachments row of the given entityType — the "one asset, many entity
 * types" model (§6.1) — mirroring how routes/posts.ts records the asset at
 * upload time.
 *
 * GATED + fail-soft: when `media_canonical_enabled` is off (the current dark
 * state) this returns {null,null} after a single flag read and performs NO
 * media_assets / media_attachments write, so the per-object path is unchanged.
 *
 * It does NOT clobber richer upload-time metadata: if an asset already exists
 * for (bucket, path) — the usual case, because the file was recorded by the
 * upload path — it reuses that row and only adds the attachment. It creates a
 * minimal asset only when none exists. URLs that are not our storage
 * (external / injected) are ignored, never guessed at.
 */
export async function recordEntityMedia(
  sc: SupabaseClient,
  input: RecordEntityMediaInput,
): Promise<{ assetId: string | null; attachmentId: string | null }> {
  const NONE = { assetId: null as string | null, attachmentId: null as string | null };
  try {
    if (!ATTACHMENT_ENTITY_TYPE_SET.has(input.entityType)) return NONE;
    // One flag read gates the whole fan-out: off ⇒ zero canonical writes.
    if (!(await isFlagEnabled(sc, "media_canonical_enabled"))) return NONE;

    const ref = appStorageUrlInfo(input.publicUrl);
    if (!ref) return NONE; const whose = classifyMemoryMediaUrl(`${ref.bucket}/${ref.path}`, input.ownerUserId).verdict; if (whose === "foreign_storage") return NONE; // external / unresolvable URL — never fabricated; another person's file is not this caller's to record or attach

    let assetId: string | null = null;
    const { data: existing, error: existingErr } = await sc
      .from("media_assets")
      .select("id, owner_user_id")
      .eq("storage_bucket", ref.bucket)
      .eq("storage_path", ref.path)
      .maybeSingle();
    // An unreadable lookup is not "no asset": creating one here could fork the
    // file's identity into a second row for the same storage key. Refuse.
    if (existingErr) return NONE;
    if ((existing as any)?.id) {
      // §6.1 fan-out is ONE OWNER'S asset in many of that owner's objects. A
      // storage key someone else owns is not this caller's to attach: the
      // readers already refuse cross-owner publication (lib/mediaAccess 3a/3b,
      // the Wall's quick-media loader), and the writer now refuses to create it.
      if ((existing as any).owner_user_id !== input.ownerUserId) return NONE;
      assetId = (existing as any).id as string;
    } else if (whose === "own_storage") { // a path that names nobody has no owner to record
      const mediaType: "image" | "video" = /\.(mp4|mov|m4v|webm)(\?|$)/i.test(input.publicUrl)
        ? "video"
        : "image";
      assetId = await recordMediaAsset(sc, {
        ownerUserId: input.ownerUserId,
        storageBucket: ref.bucket,
        storagePath: ref.path,
        publicUrl: input.publicUrl,
        mediaType,
        mimeType: mediaType === "video" ? "video/mp4" : "image/jpeg",
        // Size/dimensions are unknown at entity-creation time (the upload path
        // measured them); honest zero, staged 'processing' so it is not served
        // as ready until a dimension sweep fills it in. That sweep is the dimension sweep in lib/media/mediaProcessingWorker (census-media §32), behind media_processing_worker_enabled: it measures the stored object and completes this row with its size and dimensions, or fails it.
        sizeBytes: 0, preserveExisting: true, // a record made in the meantime keeps its owner
        sourceType: input.sourceType,
        processingStatus: "processing",
      });
    }
    if (!assetId) return NONE;

    const attachmentId = await recordMediaAttachment(sc, {
      mediaAssetId: assetId,
      entityType: input.entityType,
      entityId: input.entityId,
      position: input.position,
      isCover: input.isCover,
    });
    return { assetId, attachmentId };
  } catch {
    return NONE;
  }
}

// ── Display-media priority resolver (pure, spec §4) ───────────────────────────

export type DisplayMediaSource =
  | "user"
  | "official"
  | "provider"
  | "community"
  | "related_content"
  | "map_preview"
  | "category_artwork"
  | "generated"
  | "designed_fallback";

/** Authentic-first priority order (spec §1.4). Lower index wins. */
export const SOURCE_PRIORITY: DisplayMediaSource[] = [
  "user",
  "official",
  "provider",
  "community",
  "related_content",
  "map_preview",
  "category_artwork",
  "generated",
  "designed_fallback",
];

export interface DisplayMediaCandidate {
  uri: string | null;
  source: DisplayMediaSource;
  thumbnailUri?: string | null;
  altText?: string | null;
  attribution?: string | null;
  isGenerated?: boolean;
}

export interface DisplayMediaResult {
  uri: string | null;
  thumbnailUri: string | null;
  source: DisplayMediaSource;
  altText: string;
  attribution: string | null;
  isGenerated: boolean;
  /** When source is designed_fallback: the category key the client renders. */
  fallbackCategory: string | null;
}

/**
 * Pick the best display media from candidates by authenticity priority.
 * NEVER returns null: with no usable candidate it returns a deterministic
 * designed-fallback descriptor (the client renders category artwork), so no
 * card can collapse to a blank header (spec §3.2). Generated media is always
 * labeled (isGenerated) so it can't be misrepresented as an authentic photo.
 */
export function resolveDisplayMedia(
  candidates: DisplayMediaCandidate[],
  opts: { entityTitle: string; fallbackCategory: string },
): DisplayMediaResult {
  const usable = (candidates ?? []).filter((c) => c && typeof c.uri === "string" && c.uri.trim() !== "");
  usable.sort((a, b) => SOURCE_PRIORITY.indexOf(a.source) - SOURCE_PRIORITY.indexOf(b.source));
  const best = usable[0];
  if (best) {
    return {
      uri: best.uri,
      thumbnailUri: best.thumbnailUri ?? null,
      source: best.source,
      altText: best.altText?.trim() || opts.entityTitle,
      attribution: best.attribution ?? null,
      isGenerated: best.isGenerated === true || best.source === "generated",
      fallbackCategory: null,
    };
  }
  return {
    uri: null,
    thumbnailUri: null,
    source: "designed_fallback",
    altText: opts.entityTitle,
    attribution: null,
    isGenerated: false,
    fallbackCategory: opts.fallbackCategory,
  };
}

// ── §6 version: the compare-and-set every read-modify-write goes through ────

/** What a versioned update did. */
export type CasOutcome = "written" | "conflict" | "failed";

/**
 * casUpdateMediaAsset — update one `media_assets` row ONLY IF it is still at
 * `expectedVersion`, writing `expectedVersion + 1` (census-media §20, MD38).
 *
 * `version INTEGER NOT NULL DEFAULT 1` has existed since 0191 and nothing
 * incremented or compared it, so the §6 "versioned aggregate" was a constant.
 * Two halves now make it one:
 *
 *   • migration 3320's BEFORE UPDATE trigger sets NEW.version = OLD.version + 1
 *     on EVERY update, whoever issues it (the processing lifecycle, the upsert
 *     path, a transcode completion) — so the version moves with the row even for
 *     writers that never read it;
 *   • this function is the COMPARE half for writers that read-modify-write: the
 *     update is filtered on the version it read, and a race it lost matches zero
 *     rows. PostgREST reports a zero-row UPDATE as success (`error: null`), so the
 *     row is `.select()`ed back and counted — "no error" is not proof of a write.
 *
 * The explicit `version: expected + 1` in the patch is what the trigger would
 * set anyway; it is written too so the increment survives on a database where
 * 3320 has not been applied. Fail-closed: a row with no readable version is
 * `failed`, never written blind.
 */
export async function casUpdateMediaAsset(
  sc: SupabaseClient,
  assetId: string,
  expectedVersion: unknown,
  patch: Record<string, unknown>,
): Promise<CasOutcome> {
  if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion)) return "failed";
  try {
    const { data, error } = await sc
      .from("media_assets")
      .update({ ...patch, version: expectedVersion + 1 })
      .eq("id", assetId)
      .eq("version", expectedVersion)
      .select("id, version");
    if (error) return "failed";
    return Array.isArray(data) && data.length === 1 ? "written" : "conflict";
  } catch {
    return "failed";
  }
}

/** How many times a lost compare-and-set is re-read and re-applied. */
export const MEDIA_EDIT_MAX_ATTEMPTS = 3;

/**
 * recordMediaEdit, retried on a lost compare-and-set. Each retry RE-READS the
 * lineage and re-appends, so an edit that raced another is recorded AFTER it —
 * both survive, which is the property the version exists for. Gives up after
 * MEDIA_EDIT_MAX_ATTEMPTS and reports the conflict rather than overwriting.
 */
export async function recordMediaEditWithRetry(
  sc: SupabaseClient,
  assetId: string,
  op: string,
  opts: AppendEditOptions = {},
): Promise<RecordMediaEditResult | null> {
  let last: RecordMediaEditResult | null = null;
  for (let attempt = 0; attempt < MEDIA_EDIT_MAX_ATTEMPTS; attempt++) {
    last = await recordMediaEdit(sc, assetId, op, opts);
    if (!last || !last.conflict) return last;
  }
  return last;
}

// ── §6.1 the post → asset attachment (one asset, many objects) ───────────────

export interface RecordPostMediaInput {
  postId: string;
  authorId: string;
  /** The post's media URLs, in order. External URLs are ignored, never guessed at. */
  mediaUrls: readonly string[];
}

/**
 * recordPostMediaAttachments — link a new post to the canonical asset of each
 * storage-backed file it carries (§6.1 entity_type='post'), at position = its
 * index, cover = the first.
 *
 * WHY (census-media §20, MD44). The upload path records the asset, the postcard
 * path attaches that SAME asset to the auto-created postcard (routes/postcards.ts
 * recordEntityMedia 'postcard'), and memories and gems attach theirs — but the
 * post itself, the object the file was uploaded for, had no attachment. So the
 * one place a file is most often used was the one place the "one asset, many
 * objects" model did not reach, and the canonical read (mediaCanonicalRead,
 * entity_type='post') could never find a post's asset. This is that link.
 *
 * It creates NO new file and, where the upload already recorded one, NO new
 * asset: `recordEntityMedia` reuses the row at the same (bucket, path), and
 * refuses a storage key the author does not own.
 *
 * GATED TWICE, SO IT CANNOT WRITE WHERE THE CANONICAL WRITER CANNOT:
 *   1. `media_canonical_enabled` (read inside recordEntityMedia);
 *   2. the schema-capability probe must say `present` — the same guard the
 *      asset writer runs. Production today is flag TRUE / schema MISSING
 *      (migration 2250/2470 unapplied, owner decision MEDIA_CANONICAL_FLAG), so
 *      this writes nothing there until the owner applies the columns, at which
 *      point it resumes together with the asset writer — never before it.
 *
 * Fire-and-forget safe: never throws, returns how many links were written.
 */
export async function recordPostMediaAttachments(
  sc: SupabaseClient,
  input: RecordPostMediaInput,
): Promise<number> {
  try {
    const urls = (input.mediaUrls ?? []).filter((u) => typeof u === "string" && u.trim().length > 0);
    if (urls.length === 0 || !input.postId || !input.authorId) return 0;
    if (!(await isFlagEnabled(sc, "media_canonical_enabled"))) return 0;
    const schema = await probeCanonicalAssetSchema(sc);
    if (schema.state !== "present") return 0;
    let linked = 0;
    for (let i = 0; i < urls.length; i++) {
      const r = await recordEntityMedia(sc, {
        ownerUserId: input.authorId,
        publicUrl: urls[i]!,
        entityType: "post",
        entityId: input.postId,
        position: i,
        isCover: i === 0, sourceType: MEDIA_SOURCE_UNDECLARED, // census-media §35 MD37: a post's file is an upload, whose §6 source was never declared
      });
      if (r.attachmentId) linked++;
    }
    return linked;
  } catch {
    return 0;
  }
}

/**
 * census-media §35 (MD37). Re-exported so every writer's call site imports the
 * named undeclared source from the module it already imports the writer from.
 */
export { MEDIA_SOURCE_UNDECLARED };


/** Untrusted picker metadata preserved across an image re-encode. This supplies
 * a clock only; it cannot establish camera provenance, location or eligibility.
 * Require canonical UTC and the same plausibility window as byte metadata.
 */
export function capturedAtFromPhotoMetadata(value: unknown, now: Date = new Date()): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) return null;
  if (ms < Date.parse(EARLIEST_PLAUSIBLE_CAPTURE_ISO) || ms > now.getTime() + CAPTURE_CLOCK_SKEW_MS) return null;
  return value;
}

/** Reconcile a duplicate without rewriting richer metadata, holds or tombstones. */
async function readExistingAssetReceipt(sc: SupabaseClient, input: RecordAssetInput) {
  const { data, error } = await sc.from("media_assets")
    .select("id, version, moderation_status, deleted_at, purge_status")
    .eq("storage_bucket", input.storageBucket).eq("storage_path", input.storagePath)
    .eq("owner_user_id", input.ownerUserId).maybeSingle();
  if (error) return { id: null, error };
  if (!data || data.deleted_at || data.purge_status !== "not_requested" || ["removed", "owner_deleted"].includes(data.moderation_status)) {
    return { id: null, error: { code: "MEDIA_ASSET_UNAVAILABLE", message: "Canonical receipt absent, not owned or retired" } };
  }
  if (!Number.isSafeInteger(data.version) || data.version <= 0) {
    return { id: null, error: { code: "MEDIA_ASSET_INVALID_VERSION", message: "Canonical receipt version unavailable" } };
  }
  return { id: data.id as string, version: data.version as number, reused: true, moderationStatus: data.moderation_status as string, error: null };
}
