import { cleanupCancelledComposerUploads } from './CancelledComposerUploadCleanup.js';
/**
 * PendingUploadSweep — the one implementation of "an upload whose completion
 * never ran does not keep its unstripped original".
 *
 * census-discovery DV-77, §56. `docs/specs/discovery-architecture-v1/
 * discovery-v1-12-implementation-plan.md` Phase 0.4, verbatim: *"Redesign
 * durable ingest so no raw unstripped original can persist merely because a
 * completion handler never runs."*
 *
 * ── THE ONE PATH WHERE THAT CAN HAPPEN ──────────────────────────────────────
 * Every other upload path on this tree strips at ingest: `POST /media/upload`
 * holds the bytes and re-encodes (images) or scrubs (video) BEFORE the first
 * storage write, and refuses what it cannot strip — HEIC included. The postcard
 * transport cannot: its whole point is that the client PUTs straight to a
 * signed Storage URL and the API server never proxies the bytes. So between
 *
 *   t1  the PUT lands  (raw bytes, EXIF/GPS intact, at `<uid>/<post>/<media>.<ext>`,
 *       or in `<that>.parts/NNNNN` for a resumable upload)
 *   t2  `POST /postcards/:id/media/:mediaId/complete` downloads, strips and
 *       re-uploads in place, then marks the row `ready`
 *
 * an unstripped original sits in `post-media`, and t2 happens only if the
 * client comes back. A crash, a kill, a lost network, a backgrounded app or a
 * composer the traveller abandoned all leave it there, and so does a /complete
 * that REFUSED the bytes (it leaves the row `pending`). `post_media` rows are
 * the only record of where those bytes are: `pending` is exactly "not yet
 * stripped", and the three `processing_status` values admit nothing else.
 *
 * ── WHAT THIS IS ─────────────────────────────────────────────────────────────
 * The sweep `POST /api/postcards/sweep-orphans` has run since 2026-08-11
 * (`7aa65b61b`), MOVED here unchanged in its rules so the scheduler that was
 * never written (`lib/media/pendingUploadSweepScheduler.ts`) and that manual
 * trigger run one implementation:
 *
 *   1. `pending` rows older than the cutoff, OLDEST FIRST, a bounded batch;
 *   2. remove the object, its feed variant, its resumable parts and its poster
 *      BEFORE the row — a failed removal KEEPS the row, so the next pass can
 *      find the bytes again; deleting the row first would strand them for good;
 *   3. then delete the row.
 *
 * and three things it did not do:
 *
 *   • ORDER. The read had no order, so under a backlog larger than one batch
 *     the same rows could be re-read while the oldest raw original waited.
 *     Rows that have to be kept do not hold the first places either: the pass
 *     reads on after them.
 *   • A ROW WITH NO RECORDED PATH. `upload-url` inserts the row with
 *     `storage_path = ''` and backfills it in a second statement whose error
 *     was never read (supabase-js RESOLVES on failure), yet minted the signed
 *     URL anyway. The old sweep then saw `''`, removed nothing and deleted the
 *     row — the one pointer to bytes it had just stranded. The path is fully
 *     determined (`<user_id>/<post_id>/<id>.<ext>`, `ext` from the declared MIME
 *     through the SAME table `upload-url` used), so it is derived; a row whose
 *     path cannot be derived is KEPT and counted, never deleted blind.
 *     (`upload-url` now also refuses to mint a URL for a slot whose path did not
 *     record — see routes/postcards.ts.)
 *   • A ROW THAT COMPLETED MEANWHILE. Re-read activity, then atomically withdraw
 *     the expired pending source before removing its bytes. A completion or
 *     renewal that wins that row lock causes withdrawal to refuse cleanup.
 *
 * ── WHAT IT DOES NOT DECIDE ─────────────────────────────────────────────────
 * The cutoff and the batch are the values the route shipped with. Neither is a
 * ratified product number; see `PENDING_UPLOAD_ORPHAN_CUTOFF_MS`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { ALLOWED_MEDIA_MIME } from "../../lib/mediaPipeline.js";
import { removeObjects } from "../../lib/media/objectRemoval.js";
import { listParts, posterPathFor, partsFolderFor, MAX_RESUMABLE_PARTS } from "../../lib/postcardMediaTransport.js";
import { logger as rootLogger } from "../../lib/logger.js";

const moduleLogger = rootLogger.child({ service: "PendingUploadSweep" });

/** The bucket the postcard transport writes. `post_media.storage_bucket` overrides it per row. */
export const PENDING_UPLOAD_BUCKET = "post-media";

/**
 * THE RULE (census-discovery §81, D-W10S2-6; replaces the route's one hour): a pending slot is abandoned only
 * when no upload can still land in it under an authority the server issued. Measured from its LATEST ACTIVITY —
 * reservation, a resumable session renewing it (`renewPendingSlot`, stamped before part URLs are minted), or its
 * newest part's write — it is swept once that is older than a signed upload URL's lifetime (storage-js: "They
 * are valid for 2 hours") plus the time a PUT authorized at that URL's last valid instant can still be in
 * flight: the largest single object the transport admits (100 MiB video) at 0.5 Mbit/s is ~28 min, so 30 min.
 */
export const SIGNED_UPLOAD_URL_TTL_MS = 2 * 60 * 60 * 1000; export const PENDING_UPLOAD_PUT_GRACE_MS = 30 * 60 * 1000; export const PENDING_UPLOAD_ORPHAN_CUTOFF_MS = SIGNED_UPLOAD_URL_TTL_MS + PENDING_UPLOAD_PUT_GRACE_MS;

/** Rows per pass — the route's "cap at 200 per sweep to bound latency". Kept by D-W10S2-6: it bounds a pass's latency, not what is deleted. */
export const PENDING_UPLOAD_SWEEP_BATCH = 200;

/** How long a pass may go on reading further pages past rows it had to keep. The first page is always finished. */
export const PENDING_UPLOAD_SWEEP_BUDGET_MS = 2 * 60 * 1000;

interface LogLike {
  warn?: (obj: unknown, msg?: string) => void;
  error?: (obj: unknown, msg?: string) => void;
}

export type PendingUploadSweepResult =
  | {
      ok: true;
      /** Rows whose bytes AND row are gone. */
      swept: number;
      /** Rows kept for a later pass: a removal or a delete failed, or no path could be derived. */
      errors: number;
      /** Rows the pass looked at, on all its pages. */
      examined: number;
      /** Rows skipped because they were no longer `pending` when re-read. */
      completedMeanwhile: number; /** Rows skipped because their owner is still sending (a renewal or a part newer than the cutoff) — §81. */ stillSending: number;
      /** TRUE when the pass stopped at its batch, its time or a page it could not read: more orphans may be waiting. */
      more: boolean;
    }
  /** `post_media` could not be read. NOT zero work: nothing is known. */
  | { ok: false; reason: "post_media_unreadable"; message: string };

interface PendingRow {
  id: string;
  user_id: string | null;
  post_id: string | null;
  storage_path: string | null;
  storage_bucket: string | null;
  mime_type: string | null; created_at?: string | null; updated_at?: string | null;
}

/**
 * Where a slot's bytes are. The recorded path when there is one; otherwise the
 * path `upload-url` minted, which is fully determined by the row. `null` when
 * it cannot be determined — the caller keeps such a row.
 */
export function pendingSlotPath(row: PendingRow): string | null {
  if (typeof row.storage_path === "string" && row.storage_path.length > 0) return row.storage_path;
  const ext = row.mime_type ? ALLOWED_MEDIA_MIME[row.mime_type]?.ext : undefined;
  if (!row.user_id || !row.post_id || !row.id || !ext) return null;
  return `${row.user_id}/${row.post_id}/${row.id}.${ext}`;
}

/**
 * Where the last pass of this process stopped before the end, so that slow rows it has to keep cannot use up the time
 * of every pass. It only says where to start reading: each row is read again and claimed in the database before anything
 * is removed. So another server, with a position of its own, or a restart, which begins with the oldest, changes nothing.
 */
let resumeAfter: PagePosition | null = null;
type PagePosition = Pick<PendingRow, "id" | "created_at">;

/** @internal Only call from tests. */
export function _resetPendingUploadSweepPosition(): void { resumeAfter = null; }

/**
 * One pass. Never throws: every failure is either counted (and the row kept)
 * or, for the one read the pass cannot proceed without, returned.
 *
 * `limit` bounds what a pass removes. A row it has to keep stays the oldest, so
 * it must not use up a place: the pass reads on after it, by (created_at, id),
 * until the batch is removed, no row is left or `budgetMs` is over. A pass that
 * stops before the end is continued by the next one, which returns to the oldest
 * after the end and looks at no row twice.
 */
export async function sweepAbandonedPendingUploads(
  sc: SupabaseClient,
  opts: { nowMs?: number; cutoffMs?: number; limit?: number; budgetMs?: number; log?: LogLike } = {},
): Promise<PendingUploadSweepResult> {
  const log = opts.log ?? moduleLogger;
  const limit = opts.limit ?? PENDING_UPLOAD_SWEEP_BATCH;
  const cutoff = new Date((opts.nowMs ?? Date.now()) - (opts.cutoffMs ?? PENDING_UPLOAD_ORPHAN_CUTOFF_MS)).toISOString(); const cutoffAt = Date.parse(cutoff);

  const readPage = async (after: PagePosition | null): Promise<PendingRow[] | { message: string }> => {
    try {
      let query = sc
        .from("post_media")
        .select("id, user_id, post_id, storage_path, storage_bucket, mime_type, created_at, updated_at")
        .eq("processing_status", "pending").is("recovery_snapshot", null).in("moderation_status", ["pending", "approved"])
        .lt("created_at", cutoff);
      if (after) query = query.or(`created_at.gt."${after.created_at}",and(created_at.eq."${after.created_at}",id.gt."${after.id}")`);
      const { data, error } = await query
        .order("created_at", { ascending: true }).order("id", { ascending: true })
        .limit(limit);
      if (error) {
        log.error?.({ err: error }, "pending-upload sweep: post_media unreadable — nothing swept or claimed from this page");
        return { message: String(error.message ?? "post_media unreadable") };
      }
      return (data ?? []) as PendingRow[];
    } catch (err) {
      log.error?.({ err }, "pending-upload sweep: post_media read threw");
      return { message: err instanceof Error ? err.message : "post_media read threw" };
    }
  };
  const until = performance.now() + (opts.budgetMs ?? PENDING_UPLOAD_SWEEP_BUDGET_MS);
  const startAfter = resumeAfter;
  const firstPage = await readPage(startAfter);
  if (!Array.isArray(firstPage)) return { ok: false, reason: "post_media_unreadable", message: firstPage.message };

  let examined = 0; let more = false;
  let swept = 0;
  let errors = 0;
  let completedMeanwhile = 0; let stillSending = 0;

  const seen = new Set<string>();
  let last: PagePosition | null = startAfter; // the next page, or the next pass, starts after it; null: with the oldest
  async function* expired() {
    let fromOldest = startAfter === null;
    for (let page: PendingRow[] = firstPage as PendingRow[]; ;) {
      for (const row of page) {
        if (seen.has(row.id)) return; // back where this pass began
        yield row;
      }
      if (page.length < limit) {
        if (fromOldest) return;
        fromOldest = true; last = null;
      }
      if (seen.size > 0 && (swept >= limit || performance.now() >= until)) { more = true; return; }
      const next = await readPage(last);
      if (!Array.isArray(next)) { errors++; more = true; return; }
      page = next;
    }
  }

  for await (const row of expired()) {
    if (swept >= limit) { more = true; break; }
    examined++; seen.add(row.id); last = { id: row.id, created_at: row.created_at };
    try {
      const path = pendingSlotPath(row);
      if (!path) {
        // Neither recorded nor derivable. Deleting the row would delete the
        // only thing an operator could use to find the bytes; keep it.
        log.warn?.({ mediaId: row.id, mimeType: row.mime_type }, "pending-upload sweep: slot path not derivable — row kept");
        errors++;
        continue;
      }

      // Still an orphan? A /complete that finished since the batch was read
      // has stripped the bytes in place; removing them now would leave a
      // `ready` row pointing at nothing.
      const { data: still, error: stillErr } = await sc
        .from("post_media")
        .select("id, updated_at")
        .eq("id", row.id)
        .eq("processing_status", "pending").is("recovery_snapshot", null).in("moderation_status", ["pending", "approved"])
        .maybeSingle();
      if (stillErr) {
        log.warn?.({ err: stillErr, mediaId: row.id }, "pending-upload sweep: re-read failed — row kept for retry");
        errors++;
        continue;
      }
      if (!still) { completedMeanwhile++; continue; }

      const bucket = sc.storage.from(row.storage_bucket || PENDING_UPLOAD_BUCKET); const activity = await latestSlotActivityMs(bucket, path, [row.created_at, row.updated_at, (still as { updated_at?: string | null }).updated_at]); if (activity === "unreadable") { log.warn?.({ mediaId: row.id }, "pending-upload sweep: parts listing unreadable — row kept"); errors++; continue; } if (activity >= cutoffAt) { stillSending++; continue; } // §81: an owner still sending is never swept
      // Claim the expired source under its row lock before touching Storage.
      // Completion or renewal winning first makes this return false; withdrawal
      // winning first prevents either from reviving or renewing the same slot.
      const { data: claimed, error: claimErr } = await sc.rpc("withdraw_postcard_media", {
        p_actor: row.user_id, p_post: row.post_id, p_media: row.id, p_before: cutoff,
      });
      if (claimErr) { errors++; log.warn?.({ err: claimErr, mediaId: row.id }, "pending-upload sweep: withdrawal failed — bytes retained"); continue; }
      if (claimed !== true) { completedMeanwhile++; continue; }
      // The expiry RPC checks age and recovery, but moderation can change
      // while the slot is being listed. Read the withdrawn row before deleting
      // bytes. The database freezes it on withdrawal (4039).
      const { data: frozen, error: frozenErr } = await sc.from("post_media")
        .select("deleted_at")
        .eq("id", row.id).eq("processing_status", "pending")
        .is("recovery_snapshot", null).in("moderation_status", ["pending", "approved"])
        .maybeSingle();
      if (frozenErr || !frozen?.deleted_at) {
        errors++;
        log.warn?.({ mediaId: row.id }, "pending-upload sweep: clean withdrawal unconfirmed — bytes retained");
        continue;
      }
      // A successful removal can still skip an object. Keep the slot until
      // every requested name has a receipt or a verified absence.
      // The folder belongs to this slot alone, but its owner can write other
      // names there. So everything listed goes, whatever it is called.
      const listed = await listParts(bucket, path);
      if (!listed.ok) {
        log.warn?.({ mediaId: row.id }, "pending-upload sweep: parts listing unreadable — row kept");
        errors++;
        continue;
      }
      const paths = [path, `${path}.feed.jpg`, posterPathFor(path),
        ...listed.parts.map(part => `${partsFolderFor(path)}/${part.name}`)];
      const removed = await removeObjects(sc, row.storage_bucket || PENDING_UPLOAD_BUCKET, paths);
      if (removed.refused || removed.inDoubt.length) {
        log.warn?.({ mediaId: row.id, outstanding: removed.inDoubt.length }, "pending-upload sweep: removal unconfirmed — row kept for retry");
        errors++;
        continue;
      }
      // A subfolder, or names past the end of the first list, are still there.
      const left = listed.parts.length ? await listParts(bucket, path) : listed;
      if (!left.ok || left.parts.length) {
        log.warn?.({ mediaId: row.id }, "pending-upload sweep: the parts folder is not empty yet — row kept for retry");
        errors++;
        continue;
      }

      const { error: delErr } = await sc.from("post_media").delete().eq("id", row.id);
      if (delErr) {
        log.warn?.({ err: delErr, mediaId: row.id }, "pending-upload sweep: row delete failed — the bytes are gone, the row is retried");
        errors++;
      } else {
        swept++;
      }
    } catch (err) {
      log.warn?.({ err, mediaId: row.id }, "pending-upload sweep: unexpected error — row kept");
      errors++;
    }
  }

  resumeAfter = more ? last : null;

  const drafts = await cleanupCancelledComposerUploads(sc, cutoff, limit);
  errors += drafts.errors;
  return { ok: true, swept, errors, examined, completedMeanwhile, stillSending, more };
}

// ── census-discovery §81 (DV-77; register D-W10S2-6) — latest activity ──────

/** A listing entry, as Supabase Storage returns one (timestamps are ISO strings). */
interface ListedObject { name?: string; updated_at?: string | null; created_at?: string | null }

/**
 * The latest instant anything happened to a slot: the row's reservation and
 * renewal times, and the newest write in its resumable parts folder. An
 * unreadable listing is "unreadable" — never "no parts" — and the caller keeps
 * the row: a deletion must not run on a guess about whether its owner is still
 * sending.
 */
export async function latestSlotActivityMs(
  bucket: { list: (folder: string, opts?: Record<string, unknown>) => Promise<{ data: ListedObject[] | null; error: { message?: string } | null }> },
  storagePath: string,
  rowInstants: ReadonlyArray<string | null | undefined>,
): Promise<number | "unreadable"> {
  let latest = Number.NEGATIVE_INFINITY;
  for (const t of rowInstants) {
    const ms = typeof t === "string" ? Date.parse(t) : NaN;
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  let listed: Awaited<ReturnType<typeof bucket.list>>;
  try {
    listed = await bucket.list(partsFolderFor(storagePath), { limit: MAX_RESUMABLE_PARTS + 50 });
  } catch {
    return "unreadable";
  }
  if (listed.error || !Array.isArray(listed.data)) return "unreadable";
  for (const o of listed.data) {
    const ms = Date.parse(String(o.updated_at ?? o.created_at ?? ""));
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  return latest;
}

/**
 * Stamp a pending slot as renewed, BEFORE a resumable session mints part URLs
 * for it, so the sweep measures from the moment a live upload authority was
 * last issued. Only a still-`pending` row is touched. A failed stamp is
 * reported, and the session refuses rather than mint URLs the sweep cannot see.
 */
export async function renewPendingSlot(
  sc: SupabaseClient,
  mediaId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { data, error } = await sc.rpc("renew_postcard_upload", { p_media: mediaId });
  if (error || data !== true) return { ok: false, message: String(error?.message ?? "Upload is no longer accepting renewal") };
  return { ok: true };
}
