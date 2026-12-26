/**
 * Story retention — the purge over the owner's archive.
 *
 * Owner decisions, 2026-09-22. What this job does, and nothing else:
 *
 *   1. An expired Story is permanently purged at `expires_at + 365 days`.
 *   2. An owner-deleted Story is permanently purged at `deleted_at + 30 days`.
 *      Before that it is recoverable by its owner and by nobody else.
 *   3. Viewer lists, reactions and story-specific private replies are purged at
 *      `expires_at + 30 days`, or earlier when the parent Story goes.
 *   6. A Story's media is NOT deleted while its owner still uses the same
 *      bytes somewhere else (a saved Highlight, a Memory item, a post, a
 *      message, another Story: referenceUses() has them all).
 *      The Story row is still purged; the bytes belong to the surviving
 *      reference. The reference does not restore audience access to the Story,
 *      because nothing here touches the expiry predicate that withholds it.
 *   7. Database and storage deletion are recoverable across partial failures.
 *
 * ── WHY A LEDGER AND NOT A DELETE STATEMENT ──────────────────────────────────
 * Two deletions have to happen for one Story — the storage object and the
 * database row — and they are in different systems with no transaction across
 * them. Whichever runs first, the process can die between them:
 *
 *   row first    the row was the only record of where the bytes live. The
 *                object is now unreferenced, unfindable and permanent. This is
 *                the failure decision 7 names by name.
 *   object first the row survives pointing at bytes that are gone: the archive
 *                shows a dead thumbnail until the next pass.
 *
 * So neither runs first. `story_purge_queue` (migration 2998) is written FIRST,
 * carrying the storage path, and is removed only once BOTH deletions have been
 * confirmed by reading the world back. A crash at any point leaves a durable
 * entry that the next pass retries. The ledger has no foreign key to `stories`
 * precisely so that it outlives the row.
 *
 * ── WHAT HAPPENS TO A FILE THAT IS KEPT ──────────────────────────────────────
 * Its entry stays too, with `object_retained_reason` and `row_deleted_at` set.
 * Nothing else in this product removes the file of a deleted message or post,
 * so an entry that was cleared here would leave the bytes behind forever once
 * that other use is over. The pass asks again a day later, and every day after
 * that: while a use is left the file stays, and when the last one is gone the
 * file goes like any other. Such an entry is finished work that waits, so it is
 * neither in the backlog nor a failure.
 *
 * ── WHY EVERY SUCCESS IS A READ-BACK ─────────────────────────────────────────
 * CONTRIBUTING.md's rule, and it is not ceremony here. `storage.remove()`
 * resolves with `{ data: [] }` for a path that was never there and for a path
 * it failed to touch; supabase-js RESOLVES on database errors, so an unchecked
 * `.delete()` reads as success. A purge that reports "done" without looking is
 * how an archive silently stops being purged — and the sweep this job replaces
 * (routes/stories.ts:973) sat unwired for months with nobody able to tell.
 *
 * So: `object_deleted_at` is set only after a storage listing no longer shows
 * the object, and `row_deleted_at` only after a select by id returns nothing.
 *
 * ── WHAT THIS JOB DOES NOT DO ────────────────────────────────────────────────
 * It does not expire anything, does not change any read path, and does not
 * touch audience access. An expired Story is withheld from its audience by
 * `expires_at` at four independent layers (routes/stories.ts:497-498 and
 * :600-601, migrations/0068_stories.sql:51-53, lib/mediaAccess.ts:544-549) and
 * this file changes none of them. It also never purges `state='saved'` (the
 * media belongs to a Highlight) or `state='removed'` (a moderation record,
 * which the privacy policy retains).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../lib/logger.js";
import { appStorageUrlInfo } from "../../lib/mediaUrl.js"; import { isOwnStoredFile } from "../../lib/mediaPathOwnership.js";
import {
  resolveStoryRetentionConfig,
  retentionDatesFor,
  describeDivergence,
  type StoryRetentionConfig,
} from "./storyRetentionPolicy.js";
import { OWN_USES, usesOfFiles, type FileUse, type OwnFile, type ReferenceVerdict } from "./storyFileUses.js";
import { ownerStillHas } from "../../lib/highlightPermissions.js";
import { posterKeyFor } from "../../lib/media/storageBackedPostMedia.js";
import { STAYING_ROWS } from "../accountDeletion/ownFolders.js";
import { textsIn } from "../accountDeletion/accountFiles.js";

/** Rows enqueued, and ledger entries worked, in one pass. Keeps a tick bounded. */
export const DEFAULT_BATCH_LIMIT = 200;

/** Retry backoff for a ledger entry that could not be completed, by attempt count. */
export const RETRY_BACKOFF_MINUTES = [5, 15, 60, 240, 720] as const;

/** How long a kept file waits before the pass asks again whether anything still uses it. */
export const KEPT_FILE_RECHECK_HOURS = 24;

/** Whether the time of a Story is over, for a row that was read: the rule by which enqueueDueStories asks for them. */
function isDue(story: any, cfg: StoryRetentionConfig, nowMs: number): boolean {
  // A deleted Story ends with its recovery window, also when it was saved as a
  // Highlight before. `purgeAt` has no date for that one.
  const { purgeAt, recoverableUntil } = retentionDatesFor(story, cfg, nowMs), end = story.state === "deleted" ? recoverableUntil : purgeAt;
  return end !== null && Date.parse(end) < nowMs;
}

/**
 * Every use that keeps the bytes of a Story. `OWN_USES` are the ones the file
 * check asks as well; the ones here follow a rule of their own.
 *
 *   highlights         for as long as its owner has it: shown, or in their
 *                      archive. A deleted one never comes back, and one that
 *                      ended opens the file to nobody (lib/mediaAccess.ts 3e).
 *   memory_items       in a deleted memory too. Its photos are kept so that
 *                      support can bring it back (routes/memories.ts, DELETE).
 *   passport_memories  not a suggestion that was turned down.
 *   stories            one whose own time is not over: running, in the archive,
 *                      recoverable, saved, or removed by a moderator. One that is
 *                      due itself holds nothing, or two of them would keep the
 *                      file for each other.
 *   the rest           rows that need the file whoever made them, and that the
 *                      deletion of an account leaves alone for that reason: the
 *                      evidence of a report and the cover of a circle
 *                      (accountDeletion/ownFolders.ts).
 *
 * `memory_evidence` is deliberately absent: it has no migration in this tree
 * (services/memory/memoryDeletionLifecycle.ts:21) and does not exist in
 * production — verified 2026-09-22. It is not "checked and empty"; there is
 * nothing to check. If it is ever created, it belongs in this list.
 */
export function referenceUses(cfg: StoryRetentionConfig, nowMs: number): readonly FileUse[] {
  return [
    { table: "highlights", column: "media_url", live: (r) => ownerStillHas(r, new Date(nowMs)),
      read: (sc, q) => sc.from("highlights").select("media_url, expires_at, deleted_at, archived_at").in("media_url", q.addresses).eq("owner_id", q.owner).is("deleted_at", null) },
    { table: "memory_items", column: "media_url",
      read: (sc, q) => sc.from("memory_items").select("media_url, memories!inner(owner_id)").in("media_url", q.addresses).eq("memories.owner_id", q.owner) },
    { table: "passport_memories", column: "photo_url", live: (r) => r.status !== "dismissed",
      read: (sc, q) => sc.from("passport_memories").select("photo_url, status").in("photo_url", q.addresses).eq("user_id", q.owner) },
    { table: "stories", column: "media_url", live: (r) => !isDue(r, cfg, nowMs),
      read: (sc, q) => sc.from("stories").select("media_url, state, expires_at, deleted_at, saved_to_highlight_id").in("media_url", q.addresses).eq("owner_id", q.owner) },
    ...OWN_USES,
    ...STAYING_ROWS.filter(({ table }) => !OWN_USES.some((use) => use.table === table)).map(({ table, column, read }): FileUse =>
      ({ table, column, text: true, names: (r) => textsIn(r[column]), read: (sc, q) => read(sc, q.like, q.owner) })),
  ];
}

export interface RetentionReport {
  /** ISO time the pass started. */
  startedAt: string;
  config: StoryRetentionConfig;
  enqueuedArchive: number;
  enqueuedDeleted: number;
  /**
   * Stories settled this pass.
   *
   * NOT A DELETION COUNT, and it never was. A Story is settled when its row
   * is gone and the bytes are accounted for, which includes the two cases where
   * nothing was deleted at all. A kept file that goes later is in
   * `objectsDeleted` of that later pass, and its Story is not counted again. Read it WITH `objectsDeleted`, `retained` and
   * `external`: `completed: 10, objectsDeleted: 0` is a pass that removed no
   * bytes, and a surface that printed `completed` alone would call that a
   * successful cleanup.
   */
  completed: number;
  /**
   * OBJECTS verified absent from storage after this pass deleted them, counting
   * each file and not each entry. A photo can own three — the original, a
   * `.thumb.jpg` and a `.feed.jpg` — and a video two, with its still picture,
   * so this is deliberately not the same number as `completed`, which counts
   * Stories. It is the count that can be checked against `storage.objects` path
   * by path.
   *
   * Only objects that were PRESENT before the delete are counted. A derived
   * name that was never created is absent either way, and counting absence
   * would have the pass claim it removed files nobody made.
   */
  objectsDeleted: number;
  /**
   * OBJECTS deliberately kept because a NAMED live reference points at THAT
   * object (`referenceUses`) or because its path does not name the Story's
   * owner. Counted once, in the pass that settles the Story, and not again on
   * each day the file is still in use. Counted per file, like `objectsDeleted`, so the two can be read
   * side by side: one upload can have its original deleted and its `.feed.jpg`
   * kept, and that pass reports `objectsDeleted: 2, retained: 1`.
   *
   * What it does NOT count, stated so the number is not read as the whole
   * story: the derived copies of a primary that is itself referenced. Those
   * are kept too — the pass deletes nothing for that entry — but no reference
   * names them individually, and this is a count of objects a named reference
   * saved, not a count of files still on disk.
   */
  retained: number;
  /**
   * Entries whose `media_url` claimed no object in any of this app's buckets,
   * so there was never anything of ours to delete. Counted apart from
   * `retained` because "we chose to keep our bytes" and "these bytes were never
   * ours" are different answers to "was it deleted", and the owner asked for
   * them not to be the same number.
   */
  external: number;
  /** Entries that could not be completed and were rescheduled. */
  deferred: number;
  /** Stories whose engagement rows were purged. */
  engagementStoriesPurged: number;
  engagementRowsPurged: number;
  /** Entries still outstanding in the ledger after this pass, without those that only wait for the last use of a kept file to end. */
  backlog: number;
  /** Human-readable reasons this pass was not a clean success. Empty on success. */
  failures: string[];
}

function daysAgoIso(now: number, days: number): string {
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
}

function backoffMinutes(attempts: number): number {
  const i = Math.min(Math.max(attempts, 1), RETRY_BACKOFF_MINUTES.length) - 1;
  return RETRY_BACKOFF_MINUTES[i];
}

/**
 * Split a storage path into the directory the listing call needs and the exact
 * basename the read-back compares against. `list()` takes a prefix, never a
 * full object path, so passing the whole path returns an empty listing for an
 * object that is very much still there — which would read as "confirmed gone".
 */
export function splitStoragePath(path: string): { dir: string; base: string } {
  const i = path.lastIndexOf("/");
  return i < 0 ? { dir: "", base: path } : { dir: path.slice(0, i), base: path.slice(i + 1) };
}

/**
 * The sibling objects the uploader creates from the SAME bytes, derived from
 * the primary path rather than stored anywhere.
 *
 * WHY DERIVED AND NOT RECORDED. `POST /api/media/upload` writes up to three
 * objects for one upload: the original at `{uid}/{ts}.{ext}`, a thumbnail at
 * `{uid}/{ts}.thumb.jpg` and a feed-sized copy at `{uid}/{ts}.feed.jpg`
 * (routes/posts.ts, the `basePath` it builds before each `.upload()`). Only the
 * original is ever written to `stories.media_url`, so the purge used to delete
 * one of three objects, report success, and leave two behind with the Story row
 * gone — nothing pointing at them and nothing that would ever look again.
 *
 * A video gets no such copies, but the app sends a still picture for it right
 * after the upload (routes/mediaVideoPoster.ts), and that one is stored at
 * `{uid}/{ts}.{ext}.poster.jpg`. It is a frame of the video, so it goes with it.
 *
 * `story_purge_queue` has one bucket and one path and no room for a second, and
 * adding a child ledger is a migration, which on this project is a manual
 * production step. It is also unnecessary: the sibling names are a pure
 * function of the primary path, so the ledger already preserves everything a
 * retry needs. A failed sibling delete defers the whole entry, and the next
 * pass re-derives the same names from the same `storage_path`.
 *
 * WHAT THIS DOES NOT COVER, stated so the list is not mistaken for complete:
 * video renditions. Production holds HLS segments and subtitle files under a
 * `video/<media_asset_id>/hls/` prefix that bears no relation to the primary
 * path, written by code that exists in no branch of this repository (two
 * migrations applied to production on 2026-09-25 whose files are not here). No
 * derivation can be written for objects whose naming scheme is not in the tree,
 * and guessing one would be worse than the gap.
 */
export function derivedStoragePaths(primaryPath: string): string[] {
  // Never derive from a name that is already a derivative: `x.thumb.jpg` would
  // yield `x.thumb.thumb.jpg`, a path that has never existed, and a listing
  // that does not show it would read as a confirmed delete.
  if ([".thumb.jpg", ".feed.jpg", ".poster.jpg"].some((ending) => primaryPath.endsWith(ending))) return [];
  const dot = primaryPath.lastIndexOf(".");
  // An extensionless path, or a dot that belongs to a directory name, gives no
  // base to build on.
  if (dot <= 0 || dot < primaryPath.lastIndexOf("/")) return [];
  const base = primaryPath.slice(0, dot);
  if (!base) return [];
  const poster = posterKeyFor(primaryPath);
  return [`${base}.thumb.jpg`, `${base}.feed.jpg`, ...(poster ? [poster] : [])];
}

/**
 * The `role` claim of a Supabase client's key, when the key is a JWT and says.
 *
 * Null for anything it cannot classify: a key in the newer `sb_secret_…` /
 * `sb_publishable_…` form, an unparseable JWT, or a test double with no key at
 * all. Deliberately NOT signature-verified — this decides no trust and grants
 * no access. It reads back which role THIS process is asking as, so the one
 * mistake that would silently destroy media can be refused instead of trusted.
 * The database still enforces what the role may actually do.
 */
export function clientRoleClaim(sc: SupabaseClient): string | null {
  const key = (sc as any)?.supabaseKey;
  if (typeof key !== "string" || !key) return null;
  const parts = key.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    const role = (payload as any)?.role;
    return typeof role === "string" && role ? role : null;
  } catch {
    return null;
  }
}

/**
 * Which files of one upload are still used by something other than the Story
 * being purged, by their path.
 *
 * FAILS CLOSED, and this is the one place in this file where failing closed
 * means keeping bytes rather than deleting them. A read that errors returns the
 * file as `unverifiable`, so the object is not deleted and the entry is retried
 * later. Treating an unreadable table as "no reference" would delete a live
 * Highlight's media, which is unrecoverable; treating it as a reference costs
 * one more pass. ReferenceVerdict says why the two answers are tagged.
 *
 * A table that does not exist is a different thing from a table that would not
 * answer. PostgREST answers a missing relation with code 42P01 / PGRST205, and
 * that IS an establishable result — there are no references in a table that
 * does not exist — so it is not treated as a failure.
 *
 * Asked for each entry just before its files are removed, not once for the whole
 * pass: a photo posted while the pass runs is seen, and the addresses of a full
 * batch would not fit into one request.
 */
export async function findSurvivingReferences(
  sc: SupabaseClient,
  owner: string,
  bucket: string,
  files: readonly OwnFile[],
  cfg: StoryRetentionConfig = resolveStoryRetentionConfig(),
  nowMs: number = Date.now(),
): Promise<Map<string, ReferenceVerdict>> {
  // ── WHOSE EYES THIS READ USES ────────────────────────────────────────────
  // The correctness of everything below rests on a fact nothing in this
  // function could otherwise see: it must run on a client whose reads are NOT
  // filtered by RLS.
  //
  // A private Highlight is protected because the read shows it to the pass and
  // says nothing about its audience. But RLS on `highlights` hides a private
  // Highlight from everyone except its owner, and the SAME read
  // issued with a user key returns ZERO ROWS for a Highlight it cannot see.
  // Zero rows here does not mean "hidden", it means "nothing references these
  // bytes" — and that deletes them. The pass runs on the service-role client
  // (`lib/storyRetentionScheduler.ts`, `db ?? getServiceClient()`), and that one
  // fact is what stands between a permanent Highlight and losing its media.
  //
  // So the realistic mistake — handing this pass a user or anon client — is
  // refused rather than trusted, by the same posture as the drift assertion
  // below: refuse to decide what is safe to delete.
  //
  // WHAT THIS IS NOT, so it is not mistaken for a proof: a key is classifiable
  // only when it is a JWT carrying a `role` claim. A newer-style
  // `sb_secret_…` / `sb_publishable_…` key and a test double with no key cannot
  // be classified and are allowed through. This narrows the hazard to the
  // clients it can see; it does not remove it, and it is not a substitute for
  // handing this function the right client.
  const asking = clientRoleClaim(sc);
  if (asking && asking !== "service_role") {
    throw new Error(
      `storyRetention: the reference reads were handed a "${asking}" client — RLS would hide a private Highlight and its media would then be deleted as unreferenced. Refusing to decide what is safe to delete.`,
    );
  }

  return usesOfFiles(sc, referenceUses(cfg, nowMs), owner, bucket, files);
}

/**
 * Write ledger entries for every Story now past its window, capturing the
 * storage path before anything is destroyed. Enqueueing is idempotent: the
 * ledger's primary key is the story id, so a Story already queued is left
 * alone rather than having its attempt counter reset by a re-enqueue.
 *
 * THROWS on a read error. A purge pass that cannot see the archive must not
 * report that it found nothing to do.
 */
export async function enqueueDueStories(
  sc: SupabaseClient,
  cfg: StoryRetentionConfig,
  nowMs: number,
  limit: number,
): Promise<{ archive: number; deleted: number }> {
  const archiveCutoff = daysAgoIso(nowMs, cfg.archiveRetentionDays);
  const deletedCutoff = daysAgoIso(nowMs, cfg.deletedRecoveryDays);

  // 1. Expired archive entries.
  //    `state IN ('active','expired')` rather than 'expired' alone: a Story
  //    whose row never got flipped is still past its window, and keying the
  //    purge on the state flag would make the archive retention depend on a
  //    separate sweep having run. It is the clock that decides, not the flag.
  //    'saved' is excluded (its bytes belong to a Highlight), 'removed' is
  //    excluded (a moderation record), 'deleted' has its own shorter clock.
  const { data: archiveRows, error: archiveErr } = await sc
    .from("stories")
    .select("id, owner_id, media_url")
    .in("state", ["active", "expired"])
    .is("saved_to_highlight_id", null)
    .lt("expires_at", archiveCutoff)
    .order("expires_at", { ascending: true })
    .limit(limit);
  if (archiveErr) throw archiveErr;

  // 2. Owner-deleted entries whose recovery window has closed.
  //
  //    The window closes at whichever comes FIRST: `deleted_at + recovery
  //    days`, or the archive deadline the Story already had. Deleting is a
  //    request to remove something sooner, so it must never buy the row more
  //    time than leaving it alone would have — and without the second
  //    predicate it does. `deleted_at` is set afresh on each delete (the 2998
  //    trigger only refuses to move it while the row STAYS deleted), so
  //    delete, recover, delete renews the 30 days, and a caller repeating that
  //    cycle would hold a Story past its 365-day cap indefinitely. Capping the
  //    window at the archive deadline closes that without weakening the
  //    never-reset rule the trigger enforces.
  //
  //    `.or()` rather than two queries: one row can satisfy both predicates and
  //    enqueuing it twice is a duplicate-key round trip for nothing.
  const { data: deletedRows, error: deletedErr } = await sc
    .from("stories")
    .select("id, owner_id, media_url")
    .eq("state", "deleted")
    .not("deleted_at", "is", null)
    .or(`deleted_at.lt.${deletedCutoff},expires_at.lt.${archiveCutoff}`)
    .order("deleted_at", { ascending: true })
    .limit(limit);
  if (deletedErr) throw deletedErr;

  // The bookkeeping columns are written explicitly rather than left to the
  // table's defaults. `next_attempt_at` is a scan predicate — processPurgeQueue
  // selects on `next_attempt_at <= now` — so an entry that arrives without one
  // is invisible to the job that is supposed to work it. A column default is
  // the right belt; naming the value here is the braces, and it keeps the two
  // halves of this file honest without a round trip to read the default back.
  const nowIso = new Date(nowMs).toISOString();

  // The two result sets are paired with their reason FIRST and mapped to rows
  // ONCE, rather than each being mapped through a shared `toEntry` helper.
  // Both spellings produce the same rows; only this one is legible to
  // check:write-path-columns, whose extractor reads the object literal a
  // `.map()` callback returns but cannot follow a call to a named builder. A
  // helper here would make every column this job writes a blind spot in the
  // check that exists to catch a phantom column before it reaches the
  // database, and story_purge_queue is a brand-new table whose columns have
  // never been checked against a live schema at all.
  const queued: ReadonlyArray<{
    row: any;
    reason: "archive_expired" | "owner_deleted";
  }> = [
    ...((archiveRows ?? []) as any[]).map((row) => ({
      row,
      reason: "archive_expired" as const,
    })),
    ...((deletedRows ?? []) as any[]).map((row) => ({
      row,
      reason: "owner_deleted" as const,
    })),
  ];

  const entries = queued.map(({ row, reason }) => {
    const mediaUrl = String(row.media_url ?? "");
    const ref = appStorageUrlInfo(mediaUrl);
    return {
      story_id: row.id as string,
      owner_id: row.owner_id as string,
      media_url: mediaUrl,
      storage_bucket: ref?.bucket ?? null,
      storage_path: ref?.path ?? null,
      reason,
      enqueued_at: nowIso,
      attempts: 0,
      next_attempt_at: nowIso,
      object_deleted_at: null,
      object_retained_reason: null,
      row_deleted_at: null,
      last_attempt_at: null,
      last_error: null,
    };
  });
  if (entries.length === 0) return { archive: 0, deleted: 0 };

  // ignoreDuplicates: an entry already in the ledger is mid-retry. Re-inserting
  // it would reset attempts and next_attempt_at, turning a failing entry into
  // one that is retried every tick forever without its backoff ever growing.
  const { error: insErr } = await sc
    .from("story_purge_queue")
    .upsert(entries, { onConflict: "story_id", ignoreDuplicates: true });
  if (insErr) throw insErr;

  return {
    archive: (archiveRows ?? []).length,
    deleted: (deletedRows ?? []).length,
  };
}

/** Confirm by reading storage back that `path` is absent from `bucket`. */
/**
 * Is this object listed right now? `present: null` means the listing could not
 * be read, which is a third answer and never folded into `false` — "I could not
 * look" has caused enough damage in this file already.
 */
async function objectPresence(
  sc: SupabaseClient,
  bucket: string,
  path: string,
): Promise<{ present: boolean | null; detail: string }> {
  const { dir, base } = splitStoragePath(path);
  const { data, error } = await sc.storage.from(bucket).list(dir, { search: base, limit: 100 });
  if (error) {
    return { present: null, detail: `listing ${bucket}/${dir} failed: ${(error as any)?.message ?? "unknown"}` };
  }
  return { present: ((data ?? []) as any[]).some((o) => o?.name === base), detail: "" };
}

async function confirmObjectAbsent(
  sc: SupabaseClient,
  bucket: string,
  path: string,
): Promise<{ absent: boolean; detail: string }> {
  // Expressed through objectPresence so the two readers of the same listing
  // cannot drift apart.
  const p = await objectPresence(sc, bucket, path);
  if (p.present === null) return { absent: false, detail: p.detail };
  return p.present
    ? { absent: false, detail: `${bucket}/${path} is still listed after remove()` }
    : { absent: true, detail: "" };
}

/** Confirm by reading the table back that the Story row is gone. */
async function confirmRowAbsent(sc: SupabaseClient, storyId: string): Promise<{ absent: boolean; detail: string }> {
  const { data, error } = await sc.from("stories").select("id").eq("id", storyId).maybeSingle();
  if (error) return { absent: false, detail: `re-read of stories.${storyId} failed: ${(error as any)?.message ?? "unknown"}` };
  return data ? { absent: false, detail: `stories row ${storyId} still present after delete` } : { absent: true, detail: "" };
}

/**
 * Work the ledger: for each due entry, delete the object (unless something else
 * still references it), delete the row, verify both, and only then drop the
 * entry. An entry whose file was kept is not dropped but asked again a day later.
 *
 * THROWS on a failure to read the ledger. Per-entry failures do not throw —
 * they are recorded on the entry and retried — but they are counted and
 * reported, because a pass where every entry failed must never be reported as
 * a pass that had no work.
 */
export async function processPurgeQueue(
  sc: SupabaseClient,
  nowMs: number,
  limit: number,
  cfg: StoryRetentionConfig = resolveStoryRetentionConfig(),
): Promise<{
  completed: number;
  objectsDeleted: number;
  retained: number;
  external: number;
  deferred: number;
  failures: string[];
}> {
  const nowIso = new Date(nowMs).toISOString();
  const { data: due, error: dueErr } = await sc
    .from("story_purge_queue")
    .select("*")
    .lte("next_attempt_at", nowIso)
    .order("next_attempt_at", { ascending: true }) // the longest wait first: kept files are old entries, and by age they would hold every place
    .limit(limit);
  if (dueErr) throw dueErr;

  const entries = (due ?? []) as any[];
  if (entries.length === 0) {
    return {
      completed: 0,
      objectsDeleted: 0,
      retained: 0,
      external: 0,
      deferred: 0,
      failures: [],
    };
  }

  let completed = 0;
  let objectsDeleted = 0;
  let retained = 0;
  let external = 0;
  let deferred = 0;
  const failures: string[] = [];

  for (const entry of entries) {
    const storyId = String(entry.story_id);
    let objectDeletedAt: string | null = entry.object_deleted_at ?? null;
    let objectRetainedReason: string | null = entry.object_retained_reason ?? null;
    let rowDeletedAt: string | null = entry.row_deleted_at ?? null;
    let failure: string | null = null;
    /**
     * Which of the owner's four outcomes the BYTES got, decided where it is
     * known rather than reconstructed later from the reason string. The string
     * is for a human; this is what the counters are built from, so a reworded
     * message cannot silently move an entry between categories.
     *
     * Null for an entry resumed from a previous pass that had already removed
     * its bytes.
     */
    let byteOutcome: "deleted" | "retained" | "external" | null = null;
    /** Objects this entry removed and read back, counted only once it settles. */
    let objectsGone = 0;
    /**
     * Objects this entry kept because a named live reference points at THAT
     * object, counted only once the entry settles.
     */
    let objectsKept = 0;
    /** The Story was settled and counted in an earlier pass, and only a kept file is left to ask about. */
    const waited = objectRetainedReason !== null && rowDeletedAt !== null;
    /** Something still uses a file of this entry, so the entry stays and the question comes back. */
    let stillUsed = false;

    // ── Step 0: is the Story still over? ─────────────────────────────────────
    // An entry can wait for hours after a failure, and its owner can post an
    // archived Story again in the meantime. Then the Story runs, and nothing of
    // it is this job's any more.
    if (!objectDeletedAt && !rowDeletedAt) {
      const { data: story, error: storyErr } = await sc.from("stories")
        .select("state, expires_at, deleted_at, saved_to_highlight_id").eq("id", storyId).maybeSingle();
      if (storyErr) failure = `cannot establish whether story ${storyId} is still over: ${(storyErr as any)?.message ?? "unknown"}`;
      else if (story && !isDue(story, cfg, nowMs)) {
        const { error: dropErr } = await sc.from("story_purge_queue").delete().eq("story_id", storyId);
        if (dropErr) { deferred += 1; failures.push(`could not clear ledger entry ${storyId}: ${(dropErr as any)?.message ?? "unknown"}`); }
        continue;
      }
    }

    // ── Step 1: the bytes ────────────────────────────────────────────────────
    if (!failure && !objectDeletedAt) {
      if (!entry.storage_path || !entry.storage_bucket) {
        // media_url never resolved to one of this app's buckets. There is no
        // object of ours to delete, and saying so is not the same as claiming
        // we deleted one.
        objectRetainedReason = "no app-storage object claimed by this media_url";
        byteOutcome = "external";
      } else if (!isOwnStoredFile(String(entry.storage_bucket), String(entry.storage_path), String(entry.owner_id))) {
        // A file belongs to the person its path names, and this path does not
        // name the Story's owner. The Story may end; the file is not its to
        // remove. Settled as kept, so the entry clears and never comes back.
        objectRetainedReason = "the path of this file does not name the story owner";
        byteOutcome = "retained";
        objectsKept = 1;
        logger.warn({ storyId, bucket: String(entry.storage_bucket) }, "storyRetention: kept a file whose path does not name the story owner");
      } else {
        const bucket = String(entry.storage_bucket);
        const path = String(entry.storage_path);
        // The Story's own file and each derived sibling, asked about in ONE
        // round of reads.
        //
        // WHY THE SIBLINGS NEED ASKING ABOUT SEPARATELY. Deleting the thumbnail
        // and the feed copy with the original is only safe while nothing else
        // points at THEM. Most uses hold the address of the original, but nothing
        // in the schema stops a Highlight, a Memory item or a message from holding
        // a derived path. Asking only about the original would keep the promise
        // for the original and quietly break it for the files beside it.
        const siblings = derivedStoragePaths(path);
        const surviving = await findSurvivingReferences(sc, String(entry.owner_id), bucket,
          [{ path, alsoAs: String(entry.media_url) }, ...siblings.map((sib) => ({ path: sib }))], cfg, nowMs);
        const verdict = surviving.get(path);
        if (verdict?.kind === "unverifiable") {
          // The decisive branch. "I could not find out" is NOT "something
          // references it": retaining on an outage would be fine, but what used
          // to follow a retention was deleting the Story row and clearing the
          // ledger, which leaves the bytes with nothing pointing at them and
          // reports success. So an unverifiable source is a FAILURE: the entry
          // keeps its storage path, the row stays, and the next pass retries
          // once the source answers. This is what this file's docblock has
          // always said happened.
          failure = `cannot establish whether the bytes are still referenced — ${verdict.detail}`;
        } else if (verdict?.kind === "referenced") {
          objectRetainedReason = verdict.detail;
          byteOutcome = "retained";
          stillUsed = true;
          // The Story's own object, saved by the reference named above.
          objectsKept = 1;
        } else {
          // The original AND the siblings made from it, minus any sibling
          // something else still references. A sibling that was never created
          // is absent, which settles the same way as one that was deleted — so
          // this is safe for an upload that produced no derivatives, and for a
          // bucket that never had them.
          const deletable: string[] = [];
          const keptForReference: string[] = [];
          let siblingBlocked: string | null = null;
          for (const sib of siblings) {
            const v = surviving.get(sib);
            if (v?.kind === "referenced") keptForReference.push(`${sib} (${v.detail})`);
            else if (v?.kind === "unverifiable") {
              // Same rule as the original's: not knowing is never a licence to
              // delete. The entry defers whole rather than deleting the
              // original and leaving the question open on a file beside it.
              //
              // UNREACHABLE TODAY, and deliberately kept. The primary and its
              // siblings are resolved in ONE round against the same
              // sources, so an outage marks every one of them unverifiable —
              // including the original, which already failed this entry in
              // the branch above. There is therefore no test for this line:
              // the state it guards cannot be produced without faking the map,
              // and a test that fakes its own premise proves nothing. It stays
              // because the day resolution becomes per-url or chunked, the
              // absence of this branch would delete an original while a file
              // beside it was still in question.
              siblingBlocked = `cannot establish whether ${bucket}/${sib} is still referenced — ${v.detail}`;
              break;
            } else deletable.push(sib);
          }
          const paths = siblingBlocked ? [] : [path, ...deletable];
          // Which of these files were actually there before the delete. A
          // derived name that never existed is absent afterwards too, and so is
          // an original that went in an earlier pass, so
          // without this the pass would report having removed files nobody ever
          // created — which is the same class of lie as reporting a retention
          // as a deletion. An unreadable listing counts as neither: unknown is
          // not a number, and the read-back below still gates settling.
          const presentBefore = new Set<string>();
          for (const p of paths) {
            const pre = await objectPresence(sc, bucket, p);
            if (pre.present === true) presentBefore.add(p);
          }
          objectsKept = keptForReference.length;
          if (keptForReference.length > 0) {
            // The outcome is still "deleted" — the Story's own bytes went. The
            // ledger cannot carry both a deletion time and a retention reason
            // (story_purge_queue's outcome CHECK), so below it carries the
            // reason: that is what brings the entry back for the kept siblings.
            logger.info(
              { storyId, bucket, kept: keptForReference },
              "storyRetention: kept a derived object a surviving reference still points at",
            );
          }
          try {
            if (siblingBlocked) throw new Error(siblingBlocked);
            const { error: rmErr } = await sc.storage.from(bucket).remove(paths);
            if (rmErr) {
              failure = `remove(${bucket}/[${paths.join(", ")}]) failed: ${(rmErr as any)?.message ?? "unknown"}`;
            } else {
              // Every path is read back. `remove()` resolves with an empty data
              // array both for a path that was never there and for one it
              // failed to touch, so the listing is the only thing that
              // distinguishes them, and one unconfirmed sibling defers the
              // whole entry rather than settling it.
              const unsettled: string[] = [];
              for (const p of paths) {
                const check = await confirmObjectAbsent(sc, bucket, p);
                if (!check.absent) unsettled.push(check.detail);
              }
              if (unsettled.length === 0) {
                stillUsed = keptForReference.length > 0;
                objectDeletedAt = stillUsed ? null : nowIso;
                objectRetainedReason = stillUsed ? `kept ${keptForReference.join(", ")}` : null;
                byteOutcome = "deleted";
                // Whichever of them were really there. The entry is counted
                // separately, by `completed`.
                objectsGone = presentBefore.size;
              } else {
                failure = unsettled.join("; ");
              }
            }
          } catch (err) {
            const msg = (err as any)?.message ?? String(err);
            // A blocked sibling is already a complete sentence; only a real
            // throw from storage needs the call wrapped around it.
            failure = msg === siblingBlocked
              ? msg
              : `remove(${bucket}/[${paths.join(", ")}]) threw: ${msg}`;
          }
        }
      }
    }

    // ── Step 2: the row, only once the bytes are settled ─────────────────────
    // Ordering matters and is the whole point of the ledger: the row is the
    // archive entry the owner sees, and deleting it while the object is still
    // in doubt would leave nothing pointing at the bytes except this ledger.
    // The ledger is durable, so that is survivable — but there is no reason to
    // lean on it when waiting one pass costs nothing.
    if (!failure && !rowDeletedAt && (objectDeletedAt || objectRetainedReason)) {
      const { error: delErr } = await sc.from("stories").delete().eq("id", storyId);
      if (delErr) {
        failure = `delete stories.${storyId} failed: ${(delErr as any)?.message ?? "unknown"}`;
      } else {
        const check = await confirmRowAbsent(sc, storyId);
        if (check.absent) rowDeletedAt = nowIso;
        else failure = check.detail;
      }
    }

    // ── Step 3: settle the entry ─────────────────────────────────────────────
    const settled = !failure && rowDeletedAt !== null && (objectDeletedAt !== null || objectRetainedReason !== null);
    const count = () => {
      if (!waited) completed += 1;
      if (byteOutcome === "deleted") objectsDeleted += objectsGone;
      else if (byteOutcome === "external") external += 1;
      // Not an `else`: an entry whose own object was deleted can still have
      // kept a derived copy something else references, and reporting that
      // file as deleted is the exact confusion the owner asked us to avoid.
      if (!waited) retained += objectsKept;
    };
    if (settled && !stillUsed) {
      const { error: clearErr } = await sc.from("story_purge_queue").delete().eq("story_id", storyId);
      if (clearErr) {
        failure = `could not clear ledger entry ${storyId}: ${(clearErr as any)?.message ?? "unknown"}`;
      } else {
        count();
        continue;
      }
    }

    // Progress is persisted even when the entry did not finish, so a partially
    // completed purge never repeats the half it already did. An entry that is
    // settled but for a file somebody still needs starts its count of attempts
    // again: nothing went wrong, it only comes back later.
    const kept = settled && stillUsed;
    const attempts = kept ? 0 : Number(entry.attempts ?? 0) + 1;
    const { error: updErr } = await sc
      .from("story_purge_queue")
      .update({
        object_deleted_at: objectDeletedAt,
        object_retained_reason: objectDeletedAt ? null : objectRetainedReason,
        row_deleted_at: rowDeletedAt,
        attempts,
        last_attempt_at: nowIso,
        last_error: failure,
        next_attempt_at: new Date(nowMs + (kept ? KEPT_FILE_RECHECK_HOURS * 60 : backoffMinutes(attempts)) * 60_000).toISOString(),
      })
      .eq("story_id", storyId);
    if (kept && !updErr) { count(); continue; }
    deferred += 1;
    if (failure) failures.push(failure);
    if (updErr) failures.push(`could not record retry state for ${storyId}: ${(updErr as any)?.message ?? "unknown"}`);
  }

  return { completed, objectsDeleted, retained, external, deferred, failures };
}

/**
 * Purge viewer lists, reactions and story-specific private replies for Stories
 * past `expires_at + engagementRetentionDays` that are still in the archive.
 *
 * Stories that are being purged outright need nothing here: the three tables
 * cascade from `stories` (migrations/0068_stories.sql:57, :86, :116).
 *
 * ── ON THE REPLIES ───────────────────────────────────────────────────────────
 * The decision asked whether story replies also exist as Telegraph messages, so
 * that this policy does not silently delete an independent conversation record.
 * Verified 2026-09-22 against main at 364cfcd: `story_replies` is written by
 * exactly one route (routes/stories.ts:752, POST /stories/:id/reply), which
 * inserts into that table and nowhere else; the client calls only that endpoint
 * (travel-buddy-standalone/src/services/stories.ts:227); and the only other
 * code that touches the table is account deletion. There is no Telegraph
 * mirror, so nothing independent is destroyed here.
 */
export async function purgeExpiredEngagement(
  sc: SupabaseClient,
  cfg: StoryRetentionConfig,
  nowMs: number,
  limit: number,
): Promise<{ stories: number; rows: number; failures: string[] }> {
  const cutoff = daysAgoIso(nowMs, cfg.engagementRetentionDays);
  const failures: string[] = [];

  const { data: rows, error } = await sc
    .from("stories")
    .select("id")
    .lt("expires_at", cutoff)
    .order("expires_at", { ascending: true })
    .limit(limit);
  if (error) throw error;

  const ids = ((rows ?? []) as any[]).map((r) => String(r.id));
  if (ids.length === 0) return { stories: 0, rows: 0, failures };

  let purged = 0;
  // Literal `.from("…")` per table, for the same reason as findSurvivingReferences
  // above: `.from(table)` over a list is a blind spot to check:write-path-columns,
  // and this is a DELETE path. The verification body below stays single-sourced;
  // only the two builders differ per table.
  const engagementTables: ReadonlyArray<{
    table: string;
    del: () => any;
    count: () => any;
  }> = [
    { table: "story_views",
      del: () => sc.from("story_views").delete().in("story_id", ids),
      count: () => sc.from("story_views").select("story_id", { count: "exact", head: true }).in("story_id", ids) },
    { table: "story_reactions",
      del: () => sc.from("story_reactions").delete().in("story_id", ids),
      count: () => sc.from("story_reactions").select("story_id", { count: "exact", head: true }).in("story_id", ids) },
    { table: "story_replies",
      del: () => sc.from("story_replies").delete().in("story_id", ids),
      count: () => sc.from("story_replies").select("story_id", { count: "exact", head: true }).in("story_id", ids) },
  ];

  for (const { table, del, count: readCount } of engagementTables) {
    const { error: delErr } = await del();
    if (delErr) {
      failures.push(`purge ${table} failed: ${(delErr as any)?.message ?? "unknown"}`);
      continue;
    }
    // Read the state back rather than trusting the delete: supabase-js resolves
    // on rejection, and "0 rows deleted" and "the delete was refused" are the
    // same shape from here.
    const { count, error: cntErr } = await readCount();
    if (cntErr) {
      failures.push(`could not verify ${table} purge: ${(cntErr as any)?.message ?? "unknown"}`);
      continue;
    }
    if ((count ?? 0) > 0) {
      failures.push(`${count} ${table} rows survived the purge for ${ids.length} stories`);
      continue;
    }
    purged += 1;
  }

  return { stories: ids.length, rows: purged, failures };
}

/** Outstanding ledger entries, for the health surface: not those that only keep a file for its last use. Null when unreadable. */
export async function readPurgeBacklog(sc: SupabaseClient): Promise<number | null> {
  const { count, error } = await sc
    .from("story_purge_queue")
    .select("story_id", { count: "exact", head: true })
    .or("object_retained_reason.is.null,row_deleted_at.is.null");
  if (error) return null;
  return count ?? 0;
}

/**
 * One retention pass.
 *
 * Returns a report rather than throwing for per-entry trouble, but propagates a
 * throw when the archive or the ledger could not be READ: a pass that cannot
 * see its own work has no result to report, and reporting zero would be a
 * fabricated one.
 */
export async function runStoryRetention(
  sc: SupabaseClient,
  opts: { now?: number; limit?: number; env?: Record<string, string | undefined> } = {},
): Promise<RetentionReport> {
  const nowMs = opts.now ?? Date.now();
  const limit = opts.limit ?? DEFAULT_BATCH_LIMIT;
  const cfg = resolveStoryRetentionConfig(opts.env ?? process.env);
  const failures: string[] = cfg.divergences.map(describeDivergence);

  const enq = await enqueueDueStories(sc, cfg, nowMs, limit);
  const worked = await processPurgeQueue(sc, nowMs, limit, cfg);
  failures.push(...worked.failures);

  const engagement = await purgeExpiredEngagement(sc, cfg, nowMs, limit);
  failures.push(...engagement.failures);

  const backlog = await readPurgeBacklog(sc);
  if (backlog === null) failures.push("purge backlog is unreadable — treat the count as unknown, not zero");

  return {
    startedAt: new Date(nowMs).toISOString(),
    config: cfg,
    enqueuedArchive: enq.archive,
    enqueuedDeleted: enq.deleted,
    completed: worked.completed,
    objectsDeleted: worked.objectsDeleted,
    retained: worked.retained,
    external: worked.external,
    deferred: worked.deferred,
    engagementStoriesPurged: engagement.stories,
    engagementRowsPurged: engagement.rows,
    backlog: backlog ?? -1,
    failures,
  };
}
