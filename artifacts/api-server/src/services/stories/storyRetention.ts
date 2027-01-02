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
 *   6. A Story's media is NOT deleted while another feature still references
 *      the same bytes: a saved Highlight, a Memory, a post, a message or any
 *      other place in lib/media/fileUses.ts, or a second Story that is not
 *      being purged itself. The Story row is still purged; the bytes belong to
 *      the surviving reference. The reference does not restore audience access to the Story,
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
import { logger } from "../../lib/logger.js"; import { expireRecordOfRemovedFile } from "../media/MediaLifecycleService.js";
import { appStorageUrlInfo } from "../../lib/mediaUrl.js"; import { isOwnStoredFile } from "../../lib/mediaPathOwnership.js";
import { anyOf, askedFile, everyRow, findFileUses, portionsOf, type AskedFile, type FileUse } from "../../lib/media/fileUses.js"; import { posterKeyFor } from "../../lib/media/storageBackedPostMedia.js";
import {
  resolveStoryRetentionConfig,
  describeDivergence,
  type StoryRetentionConfig,
} from "./storyRetentionPolicy.js";

/** Rows enqueued, and ledger entries worked, in one pass. Keeps a tick bounded. */
export const DEFAULT_BATCH_LIMIT = 200;

/** Retry backoff for a ledger entry that could not be completed, by attempt count. */
export const RETRY_BACKOFF_MINUTES = [5, 15, 60, 240, 720] as const;

export interface RetentionReport {
  /** ISO time the pass started. */
  startedAt: string;
  config: StoryRetentionConfig;
  enqueuedArchive: number;
  enqueuedDeleted: number;
  /**
   * Ledger entries fully settled and removed this pass.
   *
   * NOT A DELETION COUNT, and it never was. An entry settles when the Story row
   * is gone and the bytes are accounted for, which includes the two cases where
   * nothing was deleted at all. Read it WITH `objectsDeleted`, `retained` and
   * `external`: `completed: 10, objectsDeleted: 0` is a pass that removed no
   * bytes, and a surface that printed `completed` alone would call that a
   * successful cleanup.
   */
  completed: number;
  /**
   * OBJECTS verified absent from storage after this pass deleted them, counting
   * each file and not each entry. One story can own three — the original, a
   * `.thumb.jpg` and a `.feed.jpg` — so this is deliberately not the same
   * number as `completed`, which counts ledger entries. It is the count that
   * can be checked against `storage.objects` path by path.
   *
   * Only objects that were PRESENT before the delete are counted. A derived
   * name that was never created is absent either way, and counting absence
   * would have the pass claim it removed files nobody made.
   */
  objectsDeleted: number;
  /**
   * OBJECTS deliberately kept because a NAMED live reference points at THAT
   * object — a Highlight, a post, a second Story — or because its path
   * does not name the Story's owner. Counted per file, like `objectsDeleted`, so the two can be read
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
  /** Entries still outstanding in the ledger after this pass. */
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
 * `story_purge_queue` has one bucket and one path and no room for a second, and
 * adding a child ledger is a migration, which on this project is a manual
 * production step. It is also unnecessary: the sibling names are a pure
 * function of the primary path, so the ledger already preserves everything a
 * retry needs. A failed sibling delete defers the whole entry, and the next
 * pass re-derives the same names from the same `storage_path`.
 *
 * A video gets no such copies, but the app sends a still picture for it right
 * after the upload (routes/mediaVideoPoster.ts), stored at `<video>.poster.jpg`.
 * It is a frame of the video, so it goes with it.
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
 * Which of these media URLs are still referenced by something other than the
 * Story being purged.
 *
 * FAILS CLOSED, and this is the one place in this file where failing closed
 * means keeping bytes rather than deleting them. A read that errors returns the
 * URL as `unverifiable`, so the object is not deleted and the entry is retried
 * later. Treating an unreadable table as "no reference" would delete a live
 * Highlight's media, which is unrecoverable; treating it as a reference costs
 * one more pass.
 *
 * WHY THE VERDICT IS A TAGGED OBJECT AND NOT A STRING. It used to be a string,
 * and the two answers it carried — "a Highlight references this" and "I could
 * not find out" — were indistinguishable to the caller. So the caller did the
 * one thing this docblock promises it would not: it read the outage sentinel as
 * a surviving reference, kept the bytes, DELETED the Story row, cleared the
 * ledger entry and counted the pass a success. The bytes then had nothing
 * pointing at them, which is precisely the unrecoverable state decision 7
 * names. One transient `statement timeout` on `highlights` was enough. The tag
 * is here so the two answers cannot be confused again by anything short of
 * ignoring a discriminant the compiler checks.
 *
 * A table that does not exist is a different thing from a table that would not
 * answer. PostgREST answers a missing relation with code 42P01 / PGRST205, and
 * that IS an establishable result — there are no references in a table that
 * does not exist — so it is not treated as a failure.
 */
export type ReferenceVerdict = FileUse;

export async function findSurvivingReferences(
  sc: SupabaseClient,
  mediaUrls: string[], cfg: StoryRetentionConfig = resolveStoryRetentionConfig(process.env), nowMs: number = Date.now(),
): Promise<Map<string, ReferenceVerdict>> {
  if (mediaUrls.length === 0) return new Map();

  // ── WHOSE EYES THIS READ USES ────────────────────────────────────────────
  // The correctness of everything below rests on a fact nothing in this
  // function could otherwise see: it must run on a client whose reads are NOT
  // filtered by RLS.
  //
  // A PERMANENT Highlight is protected today because the reads carry no
  // visibility filter — no `expires_at`, no `deleted_at`, no `archived_at` — so
  // a permanent Highlight's NULL expiry is a NULL in a column nobody looks at
  // and the row still counts as a surviving reference. But RLS on `highlights`
  // hides a private Highlight from everyone except its owner, and the SAME read
  // issued with a user key returns ZERO ROWS for a Highlight it cannot see.
  // Zero rows here does not mean "hidden", it means "nothing references these
  // bytes" — and that deletes them. The pass runs on the service-role client
  // (`lib/storyRetentionScheduler.ts`, `db ?? getServiceClient()`), and that one
  // fact is what stands between a permanent Highlight and losing its media.
  //
  // So the realistic mistake — handing this pass a user or anon client — is
  // refused rather than trusted: refuse to decide what is safe to delete.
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

  const files = [...new Set(mediaUrls)].map((url) => {
    const ref = appStorageUrlInfo(url);
    return ref ? askedFile(url, ref.bucket, ref.path, url) : { key: url, addresses: [url], path: null };
  });
  const uses = await findFileUses(sc, files);
  const open = files.filter(({ key }) => uses.get(key)?.kind !== "referenced");
  try {
    for (const key of await heldByAnotherStory(sc, open, cfg, nowMs)) uses.set(key, { kind: "referenced", detail: "referenced by stories.media_url" });
  } catch (error) {
    for (const { key } of open) if (!uses.has(key)) uses.set(key, { kind: "unverifiable", detail: `stories.media_url unreadable (${String((error as any)?.code ?? "") || "unknown"})` });
  }
  return uses;
}

const IDS_PER_READ = 100;

/**
 * The files that a Story outside this purge holds: one that runs, is in the
 * archive, can still be restored, is saved, or was removed by a moderator.
 *
 * A Story in the ledger that is still due does not count. Two of one upload would
 * otherwise keep the file for each other, both rows would go, and nothing would ever
 * delete it. One in the ledger that is not due any more (posted again, say) stays, so it
 * counts. One not in the ledger yet counts for now, and deletes the file on its own turn.
 */
async function heldByAnotherStory(sc: SupabaseClient, files: readonly AskedFile[], cfg: StoryRetentionConfig, nowMs: number): Promise<Set<string>> {
  const keysOf = new Map<string, string[]>();
  for (const { key, addresses } of files) for (const address of addresses) keysOf.set(address, [...(keysOf.get(address) ?? []), key]);
  const holders: Array<{ id: string; media_url: string } & Parameters<typeof isDue>[0]> = [];
  for (const names of portionsOf([...keysOf.keys()])) {
    holders.push(...await everyRow(() => anyOf(sc.from("stories").select("id, media_url, state, expires_at, deleted_at, saved_to_highlight_id"), "media_url", names)));
  }
  const due = new Set<string>();
  for (let at = 0; at < holders.length; at += IDS_PER_READ) {
    const { data, error } = await sc.from("story_purge_queue").select("story_id").in("story_id", holders.slice(at, at + IDS_PER_READ).map(({ id }) => id));
    if (error) throw error;
    for (const row of (data ?? []) as any[]) due.add(String(row.story_id));
  }
  return new Set(holders.filter((story) => !due.has(String(story.id)) || !isDue(story, cfg, nowMs)).flatMap(({ media_url }) => keysOf.get(media_url) ?? []));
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
  const archiveRows = await notInTheLedgerYet(sc, limit, (from) => sc
    .from("stories")
    .select("id, owner_id, media_url")
    .in("state", ["active", "expired"])
    .is("saved_to_highlight_id", null)
    .lt("expires_at", archiveCutoff)
    .order("expires_at", { ascending: true })
    .order("id", { ascending: true })
    .range(from, from + limit - 1));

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
  const deletedRows = await notInTheLedgerYet(sc, limit, (from) => sc
    .from("stories")
    .select("id, owner_id, media_url")
    .eq("state", "deleted")
    .not("deleted_at", "is", null)
    .or(`deleted_at.lt.${deletedCutoff},expires_at.lt.${archiveCutoff}`)
    .order("deleted_at", { ascending: true })
    .order("id", { ascending: true })
    .range(from, from + limit - 1));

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
    ...archiveRows.map((row) => ({
      row,
      reason: "archive_expired" as const,
    })),
    ...deletedRows.map((row) => ({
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
    archive: archiveRows.length,
    deleted: deletedRows.length,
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
 * entry.
 *
 * THROWS on a failure to read the ledger. Per-entry failures do not throw —
 * they are recorded on the entry and retried — but they are counted and
 * reported, because a pass where every entry failed must never be reported as
 * a pass that had no work.
 */
export async function processPurgeQueue(
  sc: SupabaseClient,
  nowMs: number,
  limit: number, cfg: StoryRetentionConfig = resolveStoryRetentionConfig(process.env),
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
    .order("enqueued_at", { ascending: true })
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

  const pending = entries.filter((e) => !e.object_deleted_at && !e.object_retained_reason && e.storage_path);

  // Every url this pass might delete bytes for, the story's own and each
  // derived sibling's, asked about in ONE round of reads.
  //
  // WHY THE SIBLINGS NEED ASKING ABOUT SEPARATELY. Deleting the thumbnail and
  // the feed copy with the original is only safe while nothing else points at
  // THEM. A Highlight holds one url (`highlights.media_url`), and a Highlight
  // made from a Story copies the Story's url verbatim — but nothing in the
  // schema stops a Highlight, a Memory item or a passport memory from holding
  // a derived path, and the owner's rule is that normal expiry preserves media
  // a permanent Highlight still references. Asking only about the original
  // would honour that rule for the original and quietly break it for the two
  // files beside it.
  //
  // The match is exact-string, as it has always been for the original: a
  // reference stored in some other form (a signed or absolute URL) is not
  // found by it. That limitation is unchanged and not newly introduced here.
  const urlsToCheck = new Set<string>();
  for (const e of pending) {
    urlsToCheck.add(String(e.media_url));
    if (e.storage_bucket && e.storage_path) {
      for (const sib of derivedStoragePaths(String(e.storage_path))) {
        urlsToCheck.add(`${String(e.storage_bucket)}/${sib}`);
      }
    }
  }
  const surviving = await findSurvivingReferences(sc, [...urlsToCheck], cfg, nowMs);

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
     * Null for an entry resumed from a previous pass, whose byte outcome was
     * decided and counted then — counting it again would double-count.
     */
    let byteOutcome: "deleted" | "retained" | "external" | null = null;
    /** Objects this entry removed and read back, counted only once it settles. */
    let objectsGone = 0;
    /**
     * Objects this entry kept because a named live reference points at THAT
     * object, counted only once the entry settles.
     */
    let objectsKept = 0;

    // ── Step 0: is the story still due? ──────────────────────────────────────
    // An entry can wait here for days, and meanwhile its owner posts the story
    // again or brings it back from the deleted ones. So it is read now, right
    // before anything is removed, and an entry that is out of date is dropped.
    if (!objectDeletedAt) {
      const { data: story, error: storyErr } = await sc
        .from("stories")
        .select("state, expires_at, deleted_at, saved_to_highlight_id")
        .eq("id", storyId)
        .maybeSingle();
      if (storyErr) {
        failure = `could not read whether the story is still due: ${(storyErr as any)?.message ?? "unknown"}`;
      } else if (story && !isDue(story, cfg, nowMs)) {
        const { error: dropErr } = await sc.from("story_purge_queue").delete().eq("story_id", storyId);
        if (dropErr) failures.push(`could not drop an entry that is out of date: ${(dropErr as any)?.message ?? "unknown"}`);
        else logger.info({ storyId }, "storyRetention: the story is not due any more; it stays");
        continue;
      }
    }

    // ── Step 1: the bytes ────────────────────────────────────────────────────
    if (!failure && !objectDeletedAt && !objectRetainedReason) {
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
        const verdict = surviving.get(String(entry.media_url));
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
          // The Story's own object, saved by the reference named above.
          objectsKept = 1;
        } else {
          const bucket = String(entry.storage_bucket);
          const path = String(entry.storage_path);
          // The original AND the siblings made from it, minus any sibling
          // something else still references. A sibling that was never created
          // is absent, which settles the same way as one that was deleted — so
          // this is safe for an upload that produced no derivatives, and for a
          // bucket that never had them.
          const siblings = derivedStoragePaths(path);
          const deletable: string[] = [];
          const keptForReference: string[] = [];
          let siblingBlocked: string | null = null;
          for (const sib of siblings) {
            const v = surviving.get(`${bucket}/${sib}`);
            if (v?.kind === "referenced") keptForReference.push(`${sib} (${v.detail})`);
            else if (v?.kind === "unverifiable") {
              // Same rule as the original's: not knowing is never a licence to
              // delete. The entry defers whole rather than deleting the
              // original and leaving the question open on a file beside it.
              //
              // It happens when the reads about the original answered and one
              // about a file beside it did not: they are asked in portions, and
              // the texts are searched for one file at a time.
              siblingBlocked = `cannot establish whether ${bucket}/${sib} is still referenced — ${v.detail}`;
              break;
            } else deletable.push(sib);
          }
          const paths = siblingBlocked ? [] : [path, ...deletable];
          // Which deletable siblings were actually there before the delete. A
          // derived name that never existed is absent afterwards too, so
          // without this the pass would report having removed files nobody ever
          // created — which is the same class of lie as reporting a retention
          // as a deletion. An unreadable listing counts as neither: unknown is
          // not a number, and the read-back below still gates settling.
          const siblingsPresentBefore = new Set<string>();
          if (!siblingBlocked) {
            for (const sib of deletable) {
              const pre = await objectPresence(sc, bucket, sib);
              if (pre.present === true) siblingsPresentBefore.add(sib);
            }
          }
          objectsKept = keptForReference.length;
          if (keptForReference.length > 0) {
            // The entry's own outcome is still "deleted" — the Story's own
            // bytes went. The ledger cannot carry both a deletion time and a
            // retention reason (story_purge_queue's outcome CHECK), so the kept
            // siblings are logged rather than silently dropped.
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
              let siblingsGone = 0;
              for (const p of paths) {
                const check = await confirmObjectAbsent(sc, bucket, p);
                if (!check.absent) unsettled.push(check.detail);
                else if (p !== path && siblingsPresentBefore.has(p)) siblingsGone += 1;
              }
              if (unsettled.length === 0) {
                objectDeletedAt = nowIso;
                byteOutcome = "deleted";
                // The original plus whichever siblings were really there. The
                // entry is counted separately, by `completed`.
                objectsGone += 1 + siblingsGone;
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

    // ── Step 1b: the record of a file that is gone ───────────────────────────
    // Asked of an earlier pass's deletion too: the file may be gone and this not yet written.
    if (!failure && objectDeletedAt && !rowDeletedAt && entry.storage_bucket && entry.storage_path) {
      const why = await expireRecordOfRemovedFile(sc, { ownerId: String(entry.owner_id), bucket: String(entry.storage_bucket), path: String(entry.storage_path) });
      if (why) failure = `the file is gone, but its record could not be closed: ${why}`;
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
    if (!failure && rowDeletedAt && (objectDeletedAt || objectRetainedReason)) {
      const { error: clearErr } = await sc.from("story_purge_queue").delete().eq("story_id", storyId);
      if (clearErr) {
        failure = `could not clear ledger entry ${storyId}: ${(clearErr as any)?.message ?? "unknown"}`;
      } else {
        completed += 1;
        if (byteOutcome === "deleted") objectsDeleted += objectsGone;
        else if (byteOutcome === "external") external += 1;
        // Not an `else`: an entry whose own object was deleted can still have
        // kept a derived copy something else references, and reporting that
        // file as deleted is the exact confusion the owner asked us to avoid.
        retained += objectsKept;
        continue;
      }
    }

    // Progress is persisted even when the entry did not finish, so a partially
    // completed purge never repeats the half it already did.
    const attempts = Number(entry.attempts ?? 0) + 1;
    const { error: updErr } = await sc
      .from("story_purge_queue")
      .update({
        object_deleted_at: objectDeletedAt,
        object_retained_reason: objectDeletedAt ? null : objectRetainedReason,
        row_deleted_at: rowDeletedAt,
        attempts,
        last_attempt_at: nowIso,
        last_error: failure,
        next_attempt_at: new Date(nowMs + backoffMinutes(attempts) * 60_000).toISOString(),
      })
      .eq("story_id", storyId);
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
  const stories = new Set<string>();
  let purged = 0;

  // The three tables are asked for what is due, not the stories: nothing on a
  // story says that its rows are gone already. The oldest 200 stories, asked for
  // once an hour, were the same 200 each time, and a newer one kept the names of
  // its viewers for as long as 200 older ones stood in the archive.
  //
  // Literal `.from("…")` per table, for the same reason as findSurvivingReferences
  // above: `.from(table)` over a list is a blind spot to check:write-path-columns,
  // and this is a DELETE path. The verification body below stays single-sourced;
  // only the builders differ per table.
  const engagementTables: ReadonlyArray<{
    table: string;
    due: () => any;
    del: (ids: string[]) => any;
    count: (ids: string[]) => any;
  }> = [
    { table: "story_views",
      due: () => sc.from("story_views").select("story_id, stories!inner(expires_at)"),
      del: (ids) => sc.from("story_views").delete().in("story_id", ids),
      count: (ids) => sc.from("story_views").select("story_id", { count: "exact", head: true }).in("story_id", ids) },
    { table: "story_reactions",
      due: () => sc.from("story_reactions").select("story_id, stories!inner(expires_at)"),
      del: (ids) => sc.from("story_reactions").delete().in("story_id", ids),
      count: (ids) => sc.from("story_reactions").select("story_id", { count: "exact", head: true }).in("story_id", ids) },
    { table: "story_replies",
      due: () => sc.from("story_replies").select("story_id, stories!inner(expires_at)"),
      del: (ids) => sc.from("story_replies").delete().in("story_id", ids),
      count: (ids) => sc.from("story_replies").select("story_id", { count: "exact", head: true }).in("story_id", ids) },
  ];

  tables: for (const { table, due, del, count: readCount } of engagementTables) {
    for (let round = 0; ; round += 1) {
      const { data: rows, error } = await due().lt("stories.expires_at", cutoff).limit(limit);
      if (error || !Array.isArray(rows)) {
        failures.push(`could not read which ${table} are due: ${(error as any)?.message ?? "no rows in the answer"}`);
        continue tables;
      }
      if (rows.length === 0) break;
      if (round === ENGAGEMENT_ROUNDS) {
        failures.push(`more ${table} are due than one pass takes`);
        continue tables;
      }
      const found = [...new Set((rows as any[]).map((r) => String(r.story_id)))];
      for (let at = 0; at < found.length; at += IDS_PER_READ) {
        const ids = found.slice(at, at + IDS_PER_READ);
        const { error: delErr } = await del(ids);
        if (delErr) {
          failures.push(`purge ${table} failed: ${(delErr as any)?.message ?? "unknown"}`);
          continue tables;
        }
        // Read the state back rather than trusting the delete: supabase-js resolves
        // on rejection, and "0 rows deleted" and "the delete was refused" are the
        // same shape from here.
        const { count, error: cntErr } = await readCount(ids);
        if (cntErr) {
          failures.push(`could not verify ${table} purge: ${(cntErr as any)?.message ?? "unknown"}`);
          continue tables;
        }
        if ((count ?? 0) > 0) {
          failures.push(`${count} ${table} rows survived the purge for ${ids.length} stories`);
          continue tables;
        }
        for (const id of ids) stories.add(id);
      }
    }
    purged += 1;
  }

  return { stories: stories.size, rows: purged, failures };
}

/** Outstanding ledger entries, for the health surface. Null when unreadable. */
export async function readPurgeBacklog(sc: SupabaseClient): Promise<number | null> {
  const { count, error } = await sc
    .from("story_purge_queue")
    .select("story_id", { count: "exact", head: true });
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
  // An entry that failed is tried again after up to twelve hours. The passes in
  // between do not touch it, and they are no success either while it is there.
  const { count: waiting, error: waitingErr } = await sc
    .from("story_purge_queue")
    .select("story_id", { count: "exact", head: true })
    .gt("attempts", 0)
    .neq("last_attempt_at", new Date(nowMs).toISOString());
  if (waitingErr) failures.push("which entries failed before is unreadable");
  else if ((waiting ?? 0) > 0) failures.push(`${waiting} that failed before still wait for their next try`);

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

/** The two questions of enqueueDueStories, asked about one row. */
function isDue(
  story: { state?: string; expires_at?: string | null; deleted_at?: string | null; saved_to_highlight_id?: string | null },
  cfg: StoryRetentionConfig,
  nowMs: number,
): boolean {
  const over = (at: string | null | undefined, days: number) => !!at && Date.parse(at) < Date.parse(daysAgoIso(nowMs, days));
  const archiveOver = over(story.expires_at, cfg.archiveRetentionDays);
  if (story.state === "deleted") return !!story.deleted_at && (archiveOver || over(story.deleted_at, cfg.deletedRecoveryDays));
  return (story.state === "active" || story.state === "expired") && !story.saved_to_highlight_id && archiveOver;
}

/** How often one pass asks each table for more: enough for a large archive, and no pass without an end. */
const ENGAGEMENT_ROUNDS = 200;

/**
 * The next `limit` stories of a list that are not in the ledger. An entry that waits for its
 * next try keeps its story, so the oldest rows can all be waiting ones, and the first page
 * alone would never get to a newer story that is due.
 */
async function notInTheLedgerYet(
  sc: SupabaseClient,
  limit: number,
  due: (from: number) => PromiseLike<{ data: any; error: any }>,
): Promise<any[]> {
  const fresh: any[] = [];
  for (let from = 0; fresh.length < limit; from += limit) {
    const { data, error } = await due(from);
    if (error) throw error;
    const rows = (data ?? []) as any[], waiting = new Set<string>();
    for (let at = 0; at < rows.length; at += IDS_PER_READ) {
      const { data: entries, error: ledgerErr } = await sc.from("story_purge_queue").select("story_id").in("story_id", rows.slice(at, at + IDS_PER_READ).map(({ id }) => id));
      if (ledgerErr) throw ledgerErr;
      for (const entry of (entries ?? []) as any[]) waiting.add(String(entry.story_id));
    }
    fresh.push(...rows.filter(({ id }) => !waiting.has(String(id))));
    if (rows.length < limit) break;
  }
  return fresh.slice(0, limit);
}
