import { eraseAccountMediaEvents } from './mediaEvents.js';
import { eraseAccountComposerUploads } from './composerUploads.js'; import { approvedRulingsReady, carryOutApprovedRulings, rowsIn, rulingStopped, stoppedAt } from './approvedRulings.js';
/**
 * AccountDeletionService
 *
 * The admin execution route is the sole production caller. It supplies an
 * explicit reason and reviewed deletion generation; this service claims the
 * existing request before any irreversible operation. Automatic scheduler and
 * cron execution are retired.
 *
 * Content and identity references are handled explicitly before auth deletion.
 * Anonymising the profile is an intermediate step, not a promise to retain a
 * tombstone: the current auth.users foreign key can cascade the profile away.
 * Final completion therefore targets the stable claimed request ID and token,
 * including when auth deletion has already cleared its user_id.
 *
 * ── Ordering ────────────────────────────────────────────────────────────────
 * Storage paths are collected BEFORE the owning DB rows are deleted, because
 * deleting posts cascades post_media away and we would lose the paths. The same
 * rule is what puts `collect_intel_evidence_paths` in section 1 rather than next
 * to the intel steps in section 3: erase_intel_for_actor deletes the evidence
 * rows, and their `reference` is the only record of where the bytes live. Section 3 starts with those steps, then each post goes after the place it had put on the shared list (postPlaces.ts).
 *
 * ── Every set-returning read is PAGED ───────────────────────────────────────
 * A range-less PostgREST read stops at the project's db-max-rows (1000 here)
 * without an error, so the reads under-returned exactly the accounts with the
 * most content and reported the deletion successful anyway. That defect had two
 * halves, and BOTH are closed here:
 *
 *   * COLLECTION (section 1) — a short read left BYTES in a bucket. Every
 *     set-returning read there goes through `pagedCollectStep`.
 *   * ROW DELETES (section 3) — a short read left ROWS in the database, which
 *     is the worse half: `tombstone_or_delete_posts` read post ids unbounded,
 *     so a user past the cap had the surplus posts neither tombstoned nor
 *     deleted, still authored by the "Deleted User" tombstone, with the step
 *     reporting ok. `delete_key_packages` carried `.limit(5000)`, above the
 *     server cap and therefore inert. Both now go through `pagedRowStep`.
 *
 * The two wrappers share ONE pager (`createPagedReader`) and differ only in the
 * sentence they warn with — objects-in-storage vs rows-in-the-database. Both
 * hand the step body a `readAll` rather than the client, so a new step cannot
 * quietly reintroduce the bug without visibly reaching around what it was
 * given. See the block comment on COLLECTION_PAGE_SIZE for why the page size
 * must stay below db-max-rows and why stopping early raises a warning instead
 * of passing silently.
 *
 * The reads deliberately NOT paged are the two existence probes in
 * `hasThirdPartyInterest`, which ask "is there at least one?" under `.limit(1)`,
 * and the single-row profile read addressed by primary key. Neither can lose
 * data by being bounded — bounding is the whole point of the first two.
 *
 * ── The gap this class of bug lives in ──────────────────────────────────────
 * `check:deletion-coverage` asks whether every user-keyed TABLE has a stated
 * fate. Nothing asks whether every stored OBJECT does. A table can be fully
 * erased — row-complete, guard green — while the bytes its rows pointed at stay
 * in the bucket, which is exactly how intel_evidence's media survived. Any new
 * table holding a storage reference must therefore be added to section 1 by
 * hand; being ERASED_BY_CASCADE says nothing about its objects.
 *
 * ── Every storage-bearing column this service knows about ───────────────────
 * The inventory, so the next person does not have to rediscover it:
 *
 *   COLLECTED (section 1), row-deleting step named alongside:
 *     post_media.storage_path / thumbnail_storage_path / feed_storage_path (+ its upload siblings); posts.media_urls / media_thumbnail_url (+ siblings) → tombstone_or_delete_posts — see collectPostUploadReferences, at the tail
 *     media_assets.storage_path / thumbnail_path        → delete_media_assets
 *     profiles.avatar_url / cover_photo_url             → anonymise_profile
 *     memory_items.media_url                            → delete_memory_items
 *     intel_evidence.reference                          → erase_intel_contributions
 *     stories.media_url                                 → delete_stories
 *     messages.media_url / media_thumbnail_url          → delete_messages
 *     hidden_gems.image_url                             → delete_hidden_gems
 *     reviews.photos (text[])                           → delete_reviews; media_generation_jobs.storage_path, in the bucket generated-media-private → erase_generated_media (generatedMedia.ts), which settles the file, the provider's copy and the row together
 *
 *     highlights, passport_memories, passport_postcards, Buddy profiles and
 *     reviews, event media, posts and drafts, collections, appeals, albums and
 *     GIFs in messages, recordings → the cascade from the identity, after the
 *     named steps — see ACCOUNT_FILE_COLUMNS in accountFiles.ts
 *
 *   NOT COLLECTED:
 *     events.cover_url, trips.cover_url, circles.cover_image_url, discovery_places.photos
 *     — the row stays. The approved rulings empty the column, then the picture goes. Nor what a
 *     report needs. It stays also if a post of theirs names it (setAsideNeeded). One with
 *     a media_assets row goes with that row, and the column then leads nowhere.
 *     Files that no row names (a replaced photo, an upload never attached): the last step before the identity reads the person's folders for them, see ownFolders.ts.
 *
 *     Every other column is either in accountFiles.ts or has its reason in
 *     test/helpers/accountFileColumns.ts. The interruption suite reads the live
 *     schema and fails on a column that is in neither. A path is only ever
 *     removed if it carries this person's own id; a media_assets row that names
 *     another file stops the deletion, because its row cannot go without it.
 *
 * ── The four client-supplied columns need guards the server-written ones do not
 * intel_evidence.reference is written by lib/intelEvidenceCapture, which has
 * ALREADY proven the object is ours and theirs. The four added here have not:
 *   * stories.media_url    — POST /stories checks appStorageUrlInfo AND
 *                            ownerFromPath === user.id (routes/stories.ts).
 *   * messages.media_url / media_thumbnail_url — POST /threads/:id/media checks
 *                            appStorageUrlInfo only; NO ownership check, so a
 *                            sender can legitimately store another user's key.
 *   * hidden_gems.image_url — `z.string().url()`, nothing more.
 *   * reviews.photos        — `z.array(z.string().url())`, nothing more.
 * A value in any of them may be a foreign URL, a data URI, someone else's key
 * or junk. So collection RESOLVES rather than trusts: a reference that does not
 * land in an allow-listed bucket is skipped (it is somebody else's URL and we
 * have no business issuing a delete for it), and one whose path names a
 * different owner is refused. On a DELETE path "should only ever hold their own
 * media" is not a guarantee, and a mismatched remove() destroys a third party's
 * file — a worse outcome than the orphan being fixed.
 */
import { logger as rootLogger } from "../../lib/logger.js"; import { randomUUID } from "node:crypto"; import { layoverEventPseudonymPatch, isMissingLayoverAuditColumn } from "../../lib/layoverEventPseudonymisation.js"; // census-layover L163: one pseudonym per deletion; ONE pseudonymisation, shared with the post-session pass (PR-R-L163a)
import { enumerateSensingRevocationReach, type SensingRevocationReachOutcome } from "./sensingRevocationReach.js";
import { pruneMemoryLineageAfterErasure, recomputeSnapshotsAfterErasure } from "./sensingErasureRecompute.js";
import { presenceFusion } from "../../presence/fusion/store.js"; import { placesOfBookings, placesOfPosts } from "./postPlaces.js";
import { resolveStoragePath } from "../../lib/storagePath.js";
import { addUnwritten, fileTargets, keyWithQuestion, looksLikeTheirs, namesWithin, plainReference, whoseFile, type FileTargets } from "./accountFiles.js";
import { requestProviderDeletionForUser } from "../identityVerification/providerErasure.js";
import { restoredRecordOf } from "../../lib/media/purgePaths.js"; import { assertAccountMediaEmpty, eraseAccountMedia, FOREIGN_MEDIA_FILE, MORE_MEDIA_RECORDS } from "./accountMediaDeletion.js";

const logger = rootLogger.child({ service: "AccountDeletionService" });

export const PROFILE_MEDIA_BUCKET = "profile-media";
export const POST_MEDIA_BUCKET = "post-media";

/**
 * The buckets a stored `<bucket>/<path>` reference is allowed to name.
 *
 * Mirrors `lib/mediaUrl`'s ALLOWED_BUCKETS, which is the allow-list every write
 * path validates against before a reference is ever persisted. Kept as an
 * explicit list here because this is a DELETE path: a reference that names
 * anything else is skipped, never coerced onto a default bucket, so a malformed
 * or foreign row can never turn into a remove() against a bucket nobody meant.
 */
const REFERENCE_BUCKETS: readonly string[] = [POST_MEDIA_BUCKET, PROFILE_MEDIA_BUCKET];

/**
 * Stamped onto every completed deletion receipt (owner ruling 3, 2026-08-23).
 *
 * A receipt that does not say which rules it ran under cannot be read later: the
 * counts alone do not tell you whether a post was kept because the doctrine said
 * to, or because the worker of the day had a bug. Bump the worker version when
 * the STEPS change; bump the policy version when the RULES do.
 */
export const DELETION_POLICY_VERSION = "d6-2026-12-24";
export const DELETION_WORKER_VERSION = "2026-12-26.1";

/** Per-step outcome. Steps are independent so one failure cannot hide another. */
export interface DeletionStepResult {
  step: string;
  ok: boolean;
  /** Rows (or storage objects) affected, when the step can report it. */
  count?: number;
  error?: string;
}

export interface DeletionOutcome {
  ok: boolean;
  /** Stable ID from the acknowledged admin claim, independent of the profile FK. */
  deletionRequestId?: string;
  userId: string;
  executedAt: string;
  steps: DeletionStepResult[];
  /** Steps that failed but are not fatal (storage, caches, best-effort writes). */
  warnings: string[];
  /**
   * Per-domain counts, mirrored onto the deletion receipt. Two separate maps
   * because "we removed 12 things" and "we kept 12 things without your name on
   * them" are different promises, and a single total would blur them.
   */
  deletedCounts: Record<string, number>;
  tombstonedCounts: Record<string, number>;
}

export interface ExecuteOptions {
  /** Active admin authorizing permanent deletion; null is refused. */
  actorId: string | null;
  reason?: string | null;
  /** The deletion generation explicitly selected by the admin. */
  generation?: string;
  /**
   * When true the profile tombstone + auth user are left alone and only the
   * content cascade runs. Used by tests; not exposed over HTTP.
   */
  contentOnly?: boolean;
}

/** Strip a public storage URL down to the object path inside `bucket`. */
export function storagePathFromPublicUrl(url: string | null | undefined, bucket: string): string | null {
  if (!url) return null;
  const marker = `/object/public/${bucket}/`;
  const idx = url.indexOf(marker);
  if (idx === -1) return null;
  const path = url.slice(idx + marker.length);
  return path.length > 0 ? path : null;
}

/**
 * Resolve ONE stored media reference and, only if it is provably this user's
 * object in one of our buckets, add it to the removal set. Returns whether it
 * was collected, so a step can report a count.
 *
 * This is the single guard every storage-reference collector routes through —
 * one implementation rather than six copies that can drift apart. Each check is
 * load-bearing on a DELETE path:
 *
 *   * resolveStoragePath is the repo's ONE reference parser. It understands
 *     `<bucket>/<path>` as well as the public / sign / authenticated URL forms,
 *     and returns a non-"path" kind for anything that is not in the bucket
 *     asked about — which is what makes trying each allowed bucket in turn safe
 *     rather than a way to cross-match one bucket's key onto another's remove().
 *   * A reference naming no allowed bucket (an external host, a data URI, a
 *     foreign object store, junk) resolves to "external"/"unresolvable"/"none"
 *     for every bucket and is SKIPPED: those bytes are not ours to delete. One
 *     that carries their id all the same is counted, and the outcome says so.
 *   * `..` and an owner mismatch RETURN rather than continue to the next bucket:
 *     the reference matched this bucket and was refused. Falling through would
 *     let a refused reference get a second chance under a different bucket.
 *   * The path's owner must equal the user being erased even for columns that
 *     "should" only hold their own media. messages.media_url provably does not
 *     — its write path validates the bucket and not the owner — and on this
 *     path a wrong answer deletes a third party's file.
 */
function collectOwnedReference(
  raw: unknown,
  userId: string,
  targets: FileTargets,
): boolean {
  const value = typeof raw === "string" ? plainReference(raw.trim()) : "";
  if (!value) return false;
  for (const bucket of REFERENCE_BUCKETS) {
    const ref = resolveStoragePath(value, bucket);
    if (ref.kind !== "path") continue;
    const whose = whoseFile(ref.path, userId);
    if (whose !== "theirs") { if (whose === "unclear" && looksLikeTheirs(value, userId)) targets.unclear.push({ bucket, path: ref.path }); return false; }
    for (const path of [ref.path, ...keyWithQuestion(value, bucket, userId)]) targets.push({ bucket, path });
    return true;
  }
  if (looksLikeTheirs(value, userId)) targets.unclear.push(...namesWithin(value, userId)); return false;
}

async function step(
  steps: DeletionStepResult[],
  name: string,
  fn: () => Promise<number | void>,
): Promise<boolean> {
  try {
    const count = await fn();
    steps.push({ step: name, ok: true, ...(typeof count === "number" ? { count } : {}) });
    return true;
  } catch (err: any) {
    const message = err?.message ?? String(err);
    steps.push({ step: name, ok: false, error: message });
    return false;
  }
}

/** Throw on a supabase-js `{ error }` envelope so `step` can record it. */
function must<T extends { error?: any }>(res: T, what: string): T {
  if (res?.error) throw new Error(`${what}: ${res.error.message ?? res.error}`);
  return res;
}

/**
 * ── PAGING: the one read path for every collection step ─────────────────────
 *
 * THE DEFECT this closes. A range-less PostgREST read is SILENTLY capped by the
 * project's `db-max-rows` — 1000 on this deployment, the figure
 * lib/intelProjectionScheduler records and paginates against, using the SAME
 * service-role client this service is handed (db-max-rows is a PostgREST server
 * setting; no role, service_role included, is exempt from it). Not one of the
 * collection steps below passed a `.range()` or a `.limit()`. So a user with
 * more rows than the cap in ANY of these tables had the surplus dropped with no
 * error: the step reported ok, with a count, and the deletion was reported
 * successful while their bytes stayed in the bucket. The failure was reserved
 * for the users with the MOST content — the worst possible distribution for it.
 *
 * PAGE SIZE MUST STAY STRICTLY BELOW db-max-rows. A SHORT page is what ends the
 * loop; if the server capped a full page at fewer rows than we asked for, the
 * loop would read that as "the end" and under-collect exactly as before. 500
 * against a recorded cap of 1000 keeps 2x of headroom, and matches the sweep in
 * lib/stamps/generationWorker. Raising this above the project's Max rows
 * setting reintroduces the bug it fixes.
 *
 * ORDERED BY PRIMARY KEY. Offset paging over an unordered read may repeat or
 * skip rows between pages, since nothing obliges Postgres to return two offsets
 * of the same query in the same order. Every table paged here has an `id` uuid
 * primary key, so `order("id")` supplies the total order the offsets index into.
 *
 * PAGE CAP: 1000 pages = 500,000 rows per collection step. An unbounded
 * `while (true)` over a paging cursor is its own hazard — a backend that
 * ignored the offset, or an off-by-one, would spin forever INSIDE a deletion —
 * so the loop terminates unconditionally. 500,000 is far above any plausible
 * per-user count in these tables (the largest, `messages`, is bounded by how
 * fast a person can type), so no real user reaches it; a backend that does is
 * malformed, and 1000 round trips is a bounded price for finding that out.
 * Hitting the cap RAISES A WARNING — the whole point of this change is that
 * under-collection is never again silent.
 */
export const COLLECTION_PAGE_SIZE = 500;
export const COLLECTION_MAX_PAGES = 1_000;

/**
 * Read EVERY row a collection query matches, one page at a time, handing each
 * page to `consume`. `build` must return a FRESH query builder per page — a
 * supabase-js builder is single-use, and re-ranging a spent one would replay
 * the first page forever.
 *
 * `consume` returns how many things that page contributed to the step's count,
 * so a step whose count is rows (post_media) and one whose count is collected
 * references (stories) both work without the pager knowing the difference.
 */
type PagedRead = (build: () => any, consume: (rows: any[]) => number) => Promise<number>;

/**
 * A reader plus the one bit of state that must outlive it: whether any read it
 * served STOPPED SHORT of the data. Both step wrappers below ask it the same
 * question, because "the read was truncated" means the same thing whether the
 * step was collecting storage paths or ids it is about to delete.
 */
type PagedReader = { readAll: PagedRead; stoppedShort: () => boolean };

/**
 * THE pager. There is exactly one, and both step wrappers build on it, so a
 * second (subtly different, subtly wrong) paging loop cannot appear alongside
 * it.
 */
function createPagedReader(): PagedReader {
  let truncated = false;

  const readAll: PagedRead = async (build, consume) => {
    let collected = 0;
    let offset = 0;
    for (let page = 0; page < COLLECTION_MAX_PAGES; page += 1) {
      const q = build();
      // `.range()` IS the paging primitive. `.limit()` is the fallback for a
      // client that implements no `.range` at all: the read is still BOUNDED,
      // and it cannot pass off a truncation as a complete read — a FULL page
      // with no way to ask for the next one is reported as truncated below,
      // exactly like the page cap.
      const canPage = typeof q.range === "function";
      const bounded = canPage
        ? q.range(offset, offset + COLLECTION_PAGE_SIZE - 1)
        : q.limit(COLLECTION_PAGE_SIZE);
      const { data, error } = await bounded;
      // Fail closed, per page: throwing puts the failure on the step and the
      // warning in the outcome. Returning what we have so far would be the
      // original defect wearing a loop. An answer without rows is no empty list.
      if (error || !Array.isArray(data)) throw new Error(error ? error.message ?? String(error) : 'the answer held no rows');
      const rows = data as any[];
      collected += consume(rows);
      // A short page is the end of the data — and the end of the requests. A
      // user whose rows fit in one page costs exactly one round trip.
      if (rows.length < COLLECTION_PAGE_SIZE) return collected;
      offset += rows.length;
      if (!canPage) { truncated = true; return collected; }
    }
    truncated = true;
    return collected;
  };

  return { readAll, stoppedShort: () => truncated };
}

/**
 * step() + pagination + both warning shapes, in ONE place.
 *
 * The step body does not get a client to read from — it gets `readAll`. That is
 * deliberate: a future collection step cannot be added unpaginated without
 * visibly reaching around the reader it was handed, which is what let this bug
 * be written six times over.
 *
 * Two distinct outcomes, two distinct warnings, neither of them silent:
 *   * the read FAILED (any page)      → the step fails and warns; whatever
 *     earlier pages collected is still removed, since a partial removal beats
 *     none, and the warning says objects may remain;
 *   * the read STOPPED SHORT (the page cap, or a client with no way to ask for
 *     a second page) → the step succeeds with what it got and warns that the
 *     collection is INCOMPLETE.
 */
async function pagedCollectStep(
  steps: DeletionStepResult[],
  warnings: string[],
  spec: { name: string; subject: string; noun: "paths" | "references"; files: FileTargets },
  run: (readAll: PagedRead) => Promise<number>,
): Promise<boolean> {
  const reader = createPagedReader();
  const ok = await step(steps, spec.name, () => run(reader.readAll)); if (!ok || reader.stoppedShort()) spec.files.unread.push(spec.subject);
  if (!ok) {
    warnings.push(`${spec.subject} objects may remain in storage — their ${spec.noun} could not be read`);
  } else if (reader.stoppedShort()) {
    warnings.push(
      `${spec.subject} objects may remain in storage — the read stopped at the ` +
        `${COLLECTION_MAX_PAGES}-page cap (${COLLECTION_MAX_PAGES * COLLECTION_PAGE_SIZE} rows) ` +
        `and the collection is INCOMPLETE`,
    );
  }
  return ok;
}

/**
 * ── The ROW-DELETE twin of pagedCollectStep ─────────────────────────────────
 *
 * The collectors were not the only unpaginated reads. Two steps in section 3
 * read a SET OF IDS and then delete by it, and a truncated read there is worse
 * than a truncated collection: a collector that stops short leaves BYTES in a
 * bucket, but one of these leaves the user's ROWS — their posts — in the
 * database, while the step still reports `ok` and the receipt still says the
 * account was erased.
 *
 * Same pager, different sentence. The collect wrapper's warnings talk about
 * objects in storage, which would be simply untrue here, so the subject is
 * spelled out by the caller and the warning is about rows. The FAILURE wording
 * is deliberately byte-identical to the ad-hoc `warnings.push(...)` these steps
 * used before, so an existing caller reading the outcome sees no change on the
 * path that already worked.
 *
 * READ EVERYTHING FIRST, THEN ACT — every caller does, and it is not optional.
 * Offset paging indexes into a result set; deleting rows from that set between
 * pages shifts every later offset backwards and the loop skips exactly as many
 * rows as it removed. Draining the reader before the first delete is what makes
 * the offsets meaningful.
 */
async function pagedRowStep(
  steps: DeletionStepResult[],
  warnings: string[],
  spec: { name: string; subject: string },
  run: (readAll: PagedRead) => Promise<number | void>,
): Promise<boolean> {
  const reader = createPagedReader();
  const ok = await step(steps, spec.name, () => run(reader.readAll));
  if (!ok) {
    warnings.push(`${spec.subject} may remain`);
  } else if (reader.stoppedShort()) {
    warnings.push(
      `${spec.subject} may remain — the read of the rows to delete stopped at the ` +
        `${COLLECTION_MAX_PAGES}-page cap (${COLLECTION_MAX_PAGES * COLLECTION_PAGE_SIZE} rows), ` +
        `so the deletion is INCOMPLETE`,
    );
  }
  return ok && !reader.stoppedShort();
}

/**
 * PostgREST `in.(…)` lists ride in the URL. Pagination just removed the
 * db-max-rows ceiling that used to keep the memory-id list short by accident,
 * so it has to be chunked on purpose: 200 uuids is ~8KB of query string, well
 * inside any proxy's limit. Same reasoning as lib/trustMaintenanceScheduler.
 */
const IN_LIST_CHUNK = 200;
function chunkIds(ids: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += IN_LIST_CHUNK) out.push(ids.slice(i, i + IN_LIST_CHUNK));
  return out;
}

/**
 * A database that does not have migration 2956 applied. PostgREST answers
 * PGRST205 for an unknown relation and Postgres answers 42P01; neither is an
 * erasure failure, so neither may abort the run.
 */
function isMissingSensingRelation(err: any): boolean {
  const code = err?.code ?? err?.details?.code;
  return code === "42P01" || code === "PGRST205";
}

/**
 * OD-MAP-4's ceiling is "up to 12 months"; 365 days is never longer than 12
 * calendar months from any start (a 12-month span is 365 or 366 days), so the
 * value always satisfies 3621's CHECK `retain_until <= pseudonymised_at + 12 months`.
 */
export { LAYOVER_AUDIT_RETENTION_DAYS } from "../../lib/layoverEventPseudonymisation.js"; // defined once there, with the 3621 missing-column test this file uses

// A server deployment setting, independent of the retired scheduler flag.
// A missing or unreadable setting is never permission to start an erasure.
import { accountDeletionEnabled as permanentDeletionEnabled } from './deletionSwitch.js';
export { permanentDeletionEnabled };

/**
 * Execute a deletion request end to end.
 *
 * Fatal steps (profile anonymisation, auth-user deletion, marking the request
 * completed) fail the call. Before Auth dispatch, a confirmed failed attempt may
 * be explicitly retried; after dispatch its claim stays held for reconciliation.
 * Unconfirmed Media, post or comment cleanup blocks finalization, preserving source and
 * request identity for retry. Other content/storage steps retain their existing
 * independent best-effort outcomes.
 */
export async function executeAccountDeletion(sc: any, userId: string, opts: ExecuteOptions): Promise<DeletionOutcome> {
  const refused = (error: string): DeletionOutcome => ({ ok: false, userId, executedAt: new Date().toISOString(), steps: [{ step: 'authorize_permanent_deletion', ok: false, error }], warnings: [], deletedCounts: {}, tombstonedCounts: {} });
  if (!permanentDeletionEnabled()) return refused(PERMANENT_DELETION_PAUSED);
  if (opts.contentOnly) return executeAccountDeletionSteps(sc, userId, opts);
  // No scheduler or stale client can begin erasure without an explicit admin
  // command against the exact deletion generation reviewed in the UI.
  if (!opts.actorId || !opts.generation || !opts.reason?.trim()) return refused('Explicit admin permanent deletion is required');
  try {
    const readiness = await sc.rpc('account_deletion_terminal_ready', { p_protocol: 4 });
    const rules = readiness.error || readiness.data !== true ? readiness : await sc.rpc('account_deletion_rules_ready'); if (rules.error || rules.data !== true) return refused(RULES_UNAVAILABLE); const checks = await sc.rpc('account_deletion_checks_ready'); if (checks.error || checks.data !== true) return refused(RULES_UNAVAILABLE); if (!await approvedRulingsReady(sc)) return refused(RULES_UNAVAILABLE);
  } catch { return refused(RULES_UNAVAILABLE); }
  const hold = await accountErasureHold(sc, userId) ?? await askedJustNow(sc, userId, opts.generation); if (hold) return refused(hold); const token = randomUUID();
  // The readiness and hold reads can take time. Recheck before claiming.
  if (!permanentDeletionEnabled()) return refused(PERMANENT_DELETION_PAUSED);
  let claim: { requestId: string; token: string };
  try {
    const { data, error } = await sc.rpc('claim_account_permanent_deletion', { p_actor: opts.actorId, p_user: userId, p_generation: opts.generation, p_token: token, p_reason: opts.reason, p_protocol: 1 });
    const held = heldInDatabase(error); if (held) return refused(held); if (!error && data?.ok === false) return refused(String(data.error ?? 'Deletion authorization unavailable'));
    if (error || data?.ok !== true || typeof data.requestId !== 'string' || data.token !== token) return refused(await releaseUnstartedClaim(sc, userId, token, opts)); claim = data;
  } catch { return refused(await releaseUnstartedClaim(sc, userId, token, opts)); }
  // Never release an uncertain execution for automatic retry. A thrown operation
  // leaves its existing claim visible for reconciliation, and recovery closed.
  const { inherited, outcome } = await runClaimedAttempt(sc, userId, opts, token, claim.requestId);
  try {
    // A confirmed pre-dispatch failure and its partial counts must commit
    // together. A prepared or uncertain Auth dispatch stays held by 4043.
    const { data: finished, error: finishError } = await sc.rpc('finish_account_deletion_attempt', {
      p_request: claim.requestId, p_token: token, p_success: outcome.ok,
      ...(!outcome.ok && {
        p_actor: opts.actorId, p_generation: opts.generation,
        p_deleted: remainingDeletionCounts(outcome.deletedCounts), p_tombstoned: remainingDeletionCounts(outcome.tombstonedCounts),
        p_policy: DELETION_POLICY_VERSION, p_worker: receiptStamp(DELETION_WORKER_VERSION, inherited, outcome),
      }),
    });
    if (finishError || finished !== true) throw new Error('Execution receipt not confirmed');
  } catch {
    outcome.ok = false;
    outcome.steps.push({ step: 'finalize_execution_claim', ok: false, error: 'Execution receipt could not be confirmed; reconciliation is required' });
  }
  return { ...outcome, deletionRequestId: claim.requestId };
}

/** Reconcile the existing terminal receipt without dispatching any erasure. */
export async function reconcileAccountDeletion(sc: any, requestId: string,
  opts: { actorId: string | null; generation: string; reason: string },
): Promise<{ ok: true; completed: true; alreadyCompleted: boolean } | { ok: false; error: string }> {
  try { const present = await identityNotYetRemoved(sc, requestId); if (present) return { ok: false, error: present };
    const { data, error } = await sc.rpc('settle_account_auth_deletion', {
      p_actor: opts.actorId, p_request: requestId, p_generation: opts.generation, p_reason: opts.reason,
    });
    if (error || data?.ok !== true || data.completed !== true || typeof data.alreadyCompleted !== 'boolean') {
      return { ok: false, error: String(error?.message ?? data?.error ?? 'Deletion outcome unavailable; keep the existing claim') };
    }
    return data;
  } catch { return { ok: false, error: 'Deletion outcome unavailable; keep the existing claim' }; }
}

// The attempt response reports locally verified removals. Its receipt already
// contains committed media and post counts, including lost acknowledgements.
function remainingDeletionCounts(counts: Record<string, number>) {
  const remaining = { ...counts };
  delete remaining.media_assets;
  delete remaining.media_events;
  // Preserve explicit zeroes for an empty enumeration without counting any
  // committed post again at partial finish or Auth dispatch.
  if (counts.posts !== undefined) remaining.posts = 0;
  return remaining;
}

async function executeAccountDeletionSteps(
  sc: any,
  userId: string,
  opts: ExecuteOptions,
  executionToken?: string,
  deletionRequestId?: string, inherited: readonly ReceiptCaveat[] = [], vendorJournal?: IdentityRedactionJournal,
): Promise<DeletionOutcome> {
  const executedAt = new Date().toISOString();
  const warnings = caveatWarnings(inherited); // starts with what is already known about an earlier attempt
  const steps: DeletionStepResult[] = [];
  const tombstonedCounts: Record<string, number> = {};
  const deletedCounts: Record<string, number> = {}; const lasting = lastingRemovals(sc, userId); // each is run twice, see eraseLateRecords
  const receipt = opts.contentOnly ? undefined : {
    p_request: deletionRequestId!, p_token: executionToken!, p_admin: opts.actorId!,
    p_generation: opts.generation!, p_policy: DELETION_POLICY_VERSION, get p_worker() { return receiptStamp(DELETION_WORKER_VERSION, inherited, { steps, warnings }); },
  };
  if (receipt) { if (!await step(steps, 'check_erasure_holds', () => refuseHeldAccount(sc, userId)) || !await step(steps, 'close_account', () => closeAccount(sc, userId))) { return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; }
    const eventsOk = await step(steps, 'erase_account_media_events', async () => {
      const deleted = await eraseAccountMediaEvents(sc, userId, receipt); deletedCounts.media_events = deleted; return deleted;
    });
    if (!eventsOk) { warnings.push('Media event erasure unconfirmed — the deletion is unfinished and no content was removed by this attempt'); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; } if (!await step(steps, "carry_out_first_rulings", async () => rowsIn(await carryOutApprovedRulings(sc, userId, { request: deletionRequestId!, token: executionToken! }, 'first')))) { warnings.push(rulingStopped(steps.at(-1)?.error, 'first')); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; }
  }
  if (!await step(steps, 'delete_sourceless_moment_contributions', () => deleteSourcelessContributions(sc, userId, !opts.contentOnly))) { warnings.push('Shared moment contributions could not be removed — nothing they point at was erased; retry is safe'); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; }
  const mediaOk = await step(steps, "erase_canonical_account_media", () =>
    eraseAccountMedia(sc, userId, {
      receipt,
      onVerified: removed => { deletedCounts.media_assets = removed; }, // set on each verified removal, so a failed attempt still reports them
    }));
  if (!mediaOk) {
    warnings.push(steps.at(-1)?.error === FOREIGN_MEDIA_FILE ? `${FOREIGN_MEDIA_FILE}. Another attempt stops in the same place until that is settled` : steps.at(-1)?.error === MORE_MEDIA_RECORDS ? `Media cleanup unconfirmed for the records that are left. ${MORE_MEDIA_RECORDS}` : "Media cleanup unconfirmed — the account deletion is unfinished; retry is safe");
    return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  }

  const draftUploadsOk = await step(steps, 'erase_account_composer_uploads', () => eraseAccountComposerUploads(sc, userId));
  if (!draftUploadsOk) { warnings.push('Draft upload cleanup unconfirmed — the account deletion is unfinished; retry is safe'); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; }
  if (!await step(steps, 'erase_generated_media', () => eraseGeneratedMedia(sc, userId, bounded => markUnconfirmedCopy(bounded, userId, receipt, warnings, deletedCounts)))) { warnings.push(`AI drafts of this person, pictures or videos, are left — the account deletion is unfinished; retry is safe. ${steps.at(-1)!.error}`); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; }
  // ── 1. Collect storage paths BEFORE the rows that hold them are deleted ────
  const storageTargets = fileTargets();

  const pmPathsOk = await pagedCollectStep(
    steps,
    warnings,
    { name: "collect_post_media_paths", subject: "post media", noun: "paths", files: storageTargets },
    (readAll) =>
      readAll(
        () =>
          sc
            .from("post_media")
            .select("storage_bucket, storage_path, thumbnail_storage_path, feed_storage_path")
            .eq("user_id", userId)
            .order("id", { ascending: true }),
        (rows) => {
          for (const row of rows) {
            const bucket = (row.storage_bucket as string) || POST_MEDIA_BUCKET;
            if (row.storage_path) collectRowPath(bucket, row.storage_path, userId, storageTargets);
            if (row.thumbnail_storage_path) collectRowPath(bucket, row.thumbnail_storage_path, userId, storageTargets);
            // feed_storage_path is the 0208 1500px derivative — a THIRD object per
            // upload, written by POST /media/upload alongside the original and the
            // thumbnail. It was never collected here, so every feed variant a user
            // ever generated survived their deletion in the private post-media
            // bucket. Same table, same row, same query: one more column.
            if (row.feed_storage_path) collectRowPath(bucket, row.feed_storage_path, userId, storageTargets);
          }
          // The count this step reports is ROWS read, as it always was.
          return rows.length;
        },
      ),
  ); await collectPostUploadReferences(sc, userId, steps, warnings, storageTargets); if (!opts.contentOnly) await collectNamedFiles(sc, userId, steps, warnings, storageTargets); // 2026-10-24: uploads named only by posts.media_urls / media_thumbnail_url (no post_media row before #795) — section 1, before tombstone_or_delete_posts blanks or deletes the row

  // The ONE collection read that is not paged, and the reason is structural
  // rather than an oversight: it is a single row addressed by primary key
  // (`.eq("id", userId).limit(1)`). There is no second page of one row, so
  // db-max-rows cannot truncate it. Every OTHER read in this section returns a
  // set and goes through pagedCollectStep.
  const pfPathsOk = await step(steps, "collect_profile_media_paths", async () => {
    const { data, error } = await sc
      .from("profiles")
      .select("avatar_url, cover_photo_url")
      .eq("id", userId)
      .limit(1);
    if (error || !Array.isArray(data)) throw new Error(error ? error.message : 'the answer held no rows');
    let found = 0;
    for (const url of [data[0]?.avatar_url, data[0]?.cover_photo_url]) {
      // Uploads are stored as `profile-media/avatars/<uid>/…`. The shared guard
      // reads that form and the older public URL, and refuses anybody else's
      // file: the column takes what the client sends.
      if (collectOwnedReference(url, userId, storageTargets)) found += 1;
      // A replaced photo that was not removed at the time is named by nothing, and only its folder shows it (ownFolders.ts).
    }
    return found;
  });
  if (!pfPathsOk) storageTargets.unread.push("profile media"); if (!pfPathsOk) warnings.push("profile media objects may remain in storage — their paths could not be read");

  // ── Memory UGC media (audit MEM·H2) ───────────────────────────────────────
  // Trip "Memories" and their photos/videos were entirely untouched by the
  // cascade: DELETE /memories/:id is a soft-delete (state='deleted', the rows
  // and their memory_items survive), and no step here ever read them. The media
  // lives in the post-media bucket at memories/{userId}/… and stayed PUBLICLY
  // served under the "Deleted User" tombstone. Collect the owner's memory ids
  // now — reused below to delete the rows — and the storage paths of their
  // items, BEFORE section 3 deletes them. No state filter: soft-deleted
  // memories still hold media, so they must be swept too.
  const memoryIds: string[] = [];
  const memPathsOk = await pagedCollectStep(
    steps,
    warnings,
    { name: "collect_memory_media_paths", subject: "memory media", noun: "paths", files: storageTargets },
    async (readAll) => {
      // BOTH reads are paged. The memory-id read is the one that feeds the
      // second, so truncating it would silently shrink the item read too — one
      // capped page here used to cost a user every item of every memory past
      // the thousandth.
      await readAll(
        () => sc.from("memories").select("id").eq("owner_id", userId).order("id", { ascending: true }),
        (rows) => {
          for (const m of rows) if (m?.id) memoryIds.push(m.id as string);
          return 0; // the count this step reports is COLLECTED PATHS, not memories
        },
      );
      if (memoryIds.length === 0) return 0;

      let found = 0;
      for (const ids of chunkIds(memoryIds)) {
        found += await readAll(
          () =>
            sc
              .from("memory_items")
              .select("media_url")
              .in("memory_id", ids)
              .order("id", { ascending: true }),
          (rows) => {
            let n = 0;
            for (const it of rows) {
              // media_url is client-supplied at insert time (addItemSchema only checks
              // it is a URL), so an owner could point an item at another user's object.
              // The shared guard removes only what is under this user's own name, so
              // account deletion can never be used to delete someone else's media.
              // It reads both stored forms: an upload through POST /media/upload is
              // `post-media/<uid>/…`, an older one `…/memories/<uid>/…`. Until
              // 2026-12-18 only the older form was read, and only as a public URL.
              if (collectOwnedReference(it?.media_url, userId, storageTargets)) {
                n += 1;
              }
            }
            return n;
          },
        );
      }
      return found;
    },
  );

  // ── IG-02 evidence media (map contributions) ──────────────────────────────
  // intel_evidence.reference holds a SEALED `<bucket>/<path>` key (census-map §45; a pre-3360 row may hold it plain) for a photo
  // or video a contributor attached to an observation (lib/intelEvidenceCapture, which alone opens it).
  // The ROWS were already erased — intel_evidence is in ERASED_BY_CASCADE and
  // erase_intel_for_actor deletes the actor's rows — so check:deletion-coverage
  // was green. The BYTES were not, and nothing checked them:
  //
  //   * POST /api/media/upload writes NO post_media row (the client persists
  //     that later, when a post is created), so an object referenced only by
  //     evidence is invisible to collect_post_media_paths;
  //   * its media_assets row is written by recordMediaAsset only when the
  //     `media_canonical_enabled` flag is on, and that flag ships OFF
  //     (migration 0191), so collect_media_asset_paths does not see it either.
  //
  // The object therefore survived in the private post-media bucket. It was
  // unreachable in practice (the uid no longer authenticates and mediaAccess
  // denies orphans) — but unreachable is not deleted when a user has asked to
  // be erased.
  //
  // ORDERING IS LOAD-BEARING. This must run here, in section 1, and not beside
  // the intel steps in section 3: `erase_intel_contributions` calls
  // erase_intel_for_actor, which deletes these very rows. Read them after that
  // and there is nothing left to read, and the bytes would be orphaned for good.
  const evPathsOk = await pagedCollectStep(
    steps,
    warnings,
    { name: "collect_intel_evidence_paths", subject: "intel evidence media", noun: "references", files: storageTargets },
    (readAll) =>
      // The reference is SEALED and names no account, so this step no longer parses
      // it: lib/intelEvidenceCapture, the one module that writes a reference, opens
      // it. It reads this account's rows under EVERY stored identity (the account id
      // and each 3002 token); `.eq("actor_id", userId)` alone matched nothing once
      // 3002 tokenised the column, and every post-3002 object would have survived.
      // The step still counts only what passes the guard below.
      collectOwnEvidenceObjectKeys(sc, userId, readAll).then(({ keys, unopenable }) => {
        let found = 0;
        for (const key of keys) {
          // Defence in depth: the producer validated bucket + owner on write
          // (appStorageUrlInfo + ownerFromPath), but a row is not a promise, so the
          // shared guard re-checks both on the OPENED key (or a legacy plain one).
          if (collectOwnedReference(key, userId, storageTargets)) found += 1;
        }
        // A sealed reference that does not open is an object this deletion cannot
        // find. Everything that did open is already collected above; the failure is
        // then recorded (the step fails, the receipt warns), never a silent zero.
        if (unopenable > 0) throw new Error(`${unopenable} sealed evidence reference(s) could not be opened (INTEL_EVIDENCE_REFERENCE_KEY unset or changed)`);
        return found;
      }),
  );

  // ── Story media ───────────────────────────────────────────────────────────
  // stories.media_url is the photo/video of a 24h story. `delete_stories` (in
  // section 3b) removes the ROWS by owner_id with no state filter, so every
  // story — active, expired and saved-to-highlight — goes; nothing else records
  // where those bytes live, and the objects survived the account deletion.
  //
  // This collection is the ONLY thing that deletes an expired story's bytes:
  // sweepExpiredStories (routes/stories.ts) used to, and no longer does, since
  // an expired story stays in the owner's private archive. The query below
  // therefore carries no state filter — every story's bytes are collected.
  //
  // POST /stories validates appStorageUrlInfo AND ownerFromPath on write, so
  // this is the best-validated of the four client-supplied columns — the guard
  // below should never fire on a row that endpoint wrote. It is still applied,
  // because "the current write path checks it" is not a property of the rows
  // already in the table.
  const storyPathsOk = await pagedCollectStep(
    steps,
    warnings,
    { name: "collect_story_media_paths", subject: "story media", noun: "references", files: storageTargets },
    (readAll) =>
      readAll(
        () => sc.from("stories").select("media_url").eq("owner_id", userId).order("id", { ascending: true }),
        (rows) => {
          let found = 0;
          for (const row of rows) {
            if (collectOwnedReference(row?.media_url, userId, storageTargets)) found += 1;
          }
          return found;
        },
      ),
  );

  // ── Message media ─────────────────────────────────────────────────────────
  // TWO objects per media message: messages.media_url and, for video, the
  // separately uploaded messages.media_thumbnail_url. `delete_messages` removes
  // the rows by sender_id, and the policy calls this "the message ciphertext we
  // remove" — the attachments were never part of that removal.
  //
  // This column is the reason the ownership guard is not optional. POST
  // /threads/:threadId/media validates appStorageUrlInfo (ours) and does NOT
  // check ownerFromPath, so a sender can store a key belonging to somebody
  // else and the row is legitimate. Collecting it unguarded would let one
  // user's deletion destroy another user's file.
  // This is also the table most likely to EXCEED one page: messages outnumber
  // every other row a user creates, so it is where the unpaginated read failed
  // first and hardest.
  const msgPathsOk = await pagedCollectStep(
    steps,
    warnings,
    { name: "collect_message_media_paths", subject: "message media", noun: "references", files: storageTargets },
    (readAll) =>
      readAll(
        () =>
          sc
            .from("messages")
            .select("media_url, media_thumbnail_url")
            .eq("sender_id", userId)
            .order("id", { ascending: true }),
        (rows) => {
          let found = 0;
          for (const row of rows) {
            // Independent: a text message has neither, a photo has only the first,
            // a video has both, and a thumbnail that fails the guard must not
            // suppress its original.
            if (collectOwnedReference(row?.media_url, userId, storageTargets)) found += 1;
            if (collectOwnedReference(row?.media_thumbnail_url, userId, storageTargets)) found += 1;
          }
          return found;
        },
      ),
  );

  // ── Hidden gem media ──────────────────────────────────────────────────────
  // hidden_gems.image_url — the representative photo of a submitted gem
  // (migration 20260804). `delete_hidden_gems` removes the rows by submitted_by.
  // The write path types it `z.string().url().max(2048)` and nothing else: no
  // bucket check, no ownership check, so the stored value is as likely to be an
  // external URL as one of ours. The guard is what separates the two.
  const gemPathsOk = await pagedCollectStep(
    steps,
    warnings,
    { name: "collect_hidden_gem_media_paths", subject: "hidden gem media", noun: "references", files: storageTargets },
    (readAll) =>
      readAll(
        () =>
          sc
            .from("hidden_gems")
            .select("image_url")
            .eq("submitted_by", userId)
            .order("id", { ascending: true }),
        (rows) => {
          let found = 0;
          for (const row of rows) {
            if (collectOwnedReference(row?.image_url, userId, storageTargets)) found += 1;
          }
          return found;
        },
      ),
  );

  // ── Review photos ─────────────────────────────────────────────────────────
  // reviews.photos is `text[] NOT NULL DEFAULT '{}'` (migration 0196), up to 3
  // URLs per review, written straight through from
  // `z.array(z.string().url()).max(3)` — unvalidated beyond being URLs.
  // `delete_reviews` removes the rows by reviewer_id.
  //
  // Being an array changes the failure mode, so it is handled explicitly: one
  // element that resolves to a foreign host, another user's key or junk is
  // skipped ON ITS OWN. It must not discard the sibling elements of the same
  // review and it must not throw, or a single bad value in one review would
  // orphan every other photo the user ever attached.
  const reviewPathsOk = await pagedCollectStep(
    steps,
    warnings,
    { name: "collect_review_photo_paths", subject: "review photo", noun: "references", files: storageTargets },
    (readAll) =>
      readAll(
        () => sc.from("reviews").select("photos").eq("reviewer_id", userId).order("id", { ascending: true }),
        (rows) => {
          let found = 0;
          for (const row of rows) {
            const photos = row?.photos;
            if (!Array.isArray(photos)) continue;
            for (const photo of photos) {
              if (collectOwnedReference(photo, userId, storageTargets)) found += 1;
            }
          }
          return found;
        },
      ),
  );

  // ── 2. Delete the storage objects ─────────────────────────────────────────
  if (receipt) await collectUnconfirmedFiles(sc, userId, receipt.p_request, steps, warnings, storageTargets); await finishCollection(sc, userId, steps, warnings, storageTargets); await setAsideNeeded(sc, userId, steps, storageTargets); if (storageTargets.length > 0) {
    const byBucket = new Map<string, string[]>(); const seenTargets = new Set<string>(); // 2026-10-24: one object named twice (a post_media row and a media_urls entry for the same upload, mid-#795) is removed once
    for (const t of storageTargets) {
      if (!byBucket.has(t.bucket)) byBucket.set(t.bucket, []);
      const targetKey = `${t.bucket}\u0000${t.path}`; if (!seenTargets.has(targetKey)) { seenTargets.add(targetKey); byBucket.get(t.bucket)!.push(t.path); }
    }
    for (const [bucket, paths] of byBucket) {
      const ok = await step(steps, `delete_storage:${bucket}`, async () => {
        const { removed, inDoubt, refused } = await removeObjects(sc, bucket, paths).catch(error => ({ removed: 0, inDoubt: paths, refused: error ?? "storage.remove" })); // Every name is tried, also after a refusal.
        for (const path of inDoubt) storageTargets.inDoubt.push({ bucket, path });
        if (refused) must({ error: refused }, "storage.remove");
        if (inDoubt.length > 0) throw new Error(`${inDoubt.length} object(s) could not be confirmed removed`);
        return removed;
      });
      if (!ok) warnings.push(`storage objects in ${bucket} may remain`);
    }
  }
  if (!await step(steps, 'confirm_file_names', async () => assertFilesNamed(storageTargets, !!receipt))) { warnings.push('Not every file that may be left could be named — the rows that name them are kept; retry is safe'); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; } if (receipt && !await recordStorageOutcome(sc, userId, receipt, steps, deletedCounts, storageTargets)) { warnings.push('Unconfirmed object removals could not be recorded — the rows that name them are kept; retry is safe'); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; }
  // ── 3. Content rows ───────────────────────────────────────────────────────
  // ── Posts: tombstone or delete, per owner ruling 4 (2026-08-23) ──────────
  //
  // "Posts become tombstones whenever other people have contributed to their
  //  thread ... Hard-delete a post only when it has no third-party comments,
  //  moderation dependency, dispute hold, or shared-history dependency."
  //
  // This used to be one unconditional DELETE, and posts CASCADEs to
  // posts_comments — so deleting a post took every reply other people had
  // written under it. The rule is conditional, and a foreign key cannot ask a
  // question, so the decision is made here, per post.
  //
  // What is checked, stated plainly rather than implied: a comment authored by
  // anyone other than the departing user, and a moderation report naming the
  // post. Dispute holds and other shared-history dependencies are NOT checked —
  // no such marker exists on posts today. When one does, it belongs in
  // hasThirdPartyInterest() and nowhere else.
  //
  // THIS FUNCTION DECIDES BETWEEN TOMBSTONE AND HARD DELETE, so its two reads
  // are preconditions for an IRREVERSIBLE action and their `.error` is
  // load-bearing. supabase-js RESOLVES on a DB error: `const { data } = await …`
  // returned the same empty array for "nobody else commented / nobody reported
  // this post" and for "posts_comments (or moderation_reports) could not be
  // read", and the empty array routes the post to the else-branch — a hard
  // DELETE that cascades away other people's comments, and takes a REPORTED
  // post together with the evidence a moderator was going to look at. There is
  // no undo and no second chance: the false "no third-party interest" is only
  // ever discovered by the person whose comment vanished.
  //
  // It THROWS rather than answering. The caller already wraps each post in
  // try/catch, collects the message into `postFailures`, keeps going with the
  // other posts, and finally throws once so the step — and therefore the
  // deletion request — is recorded as failed instead of reported complete. That
  // is the honest outcome: the post is left exactly as it was, nothing is
  // destroyed on an unread precondition, and the operator sees why.
  //
  // Note the asymmetry that makes throwing the only safe direction: guessing
  // "true" here (tombstone everything) would over-retain but is recoverable;
  // guessing "false" is not; and a deletion the user asked for that quietly
  // failed is visible in the receipt, whereas a comment thread destroyed by a
  // read blip is not visible anywhere.
  // The legacy content-only path has no permanent receipt. For permanent
  // removal the same decision runs under the 4378 post and request locks.
  async function hasThirdPartyInterest(postId: string): Promise<boolean> {
    const { data: otherComments, error: commentsErr } = await sc
      .from("posts_comments")
      .select("id")
      .eq("post_id", postId)
      .not("user_id", "is", null)
      .neq("user_id", userId)
      .limit(1);
    if (commentsErr) {
      throw new Error(
        `third-party interest for post ${postId} is unknown: posts_comments unreadable (${commentsErr.message}) — refusing to hard-delete`,
      );
    }
    if (((otherComments as any[]) ?? []).length > 0) return true;

    const { data: reports, error: reportsErr } = await sc
      .from("moderation_reports")
      .select("id")
      .eq("subject_type", "post")
      .eq("subject_id", postId)
      .limit(1);
    if (reportsErr) {
      throw new Error(
        `third-party interest for post ${postId} is unknown: moderation_reports unreadable (${reportsErr.message}) — refusing to hard-delete`,
      );
    }
    return ((reports as any[]) ?? []).length > 0;
  }
  const waitingPlaces: string[] = []; await eraseReportsAndNotices(); // before the posts: a report of theirs about a place keeps that place on the shared list (postPlaces.ts)
  //
  // THE READ IS PAGED, and this is the more serious half of the defect the
  // collectors had. `select("id").eq("author_id", …)` carried no bound, so a
  // user with more posts than db-max-rows had the surplus never even
  // considered: not tombstoned, not deleted, just left in place, authored by a
  // profile that now reads "Deleted User" — while the step reported ok and the
  // receipt said the account was erased. Silent success on ROWS rather than
  // bytes, and the same distribution as before: only the heaviest accounts.
  //
  // COLLECT ALL IDS BEFORE TOUCHING ANY POST. The else-branch hard-deletes, and
  // deleting rows out of the very set being offset-paged shifts every later
  // page backwards — a read/act interleave would skip one post for each one it
  // removed, which is the original bug reappearing as an off-by-page. Draining
  // the reader first costs one array of uuids and makes the offsets mean what
  // they say.
  //
  // No `.in()` chunking is needed here, unlike the memory and device id lists:
  // each post is acted on individually by `.eq("id", …)`, so the id list never
  // rides in a URL.
  const postsOk = await pagedRowStep(steps, warnings, { name: "tombstone_or_delete_posts", subject: "posts" }, async (readAll) => {
    const postIds: string[] = [];
    await readAll(
      () => sc.from("posts").select("id").eq("author_id", userId).order("id", { ascending: true }),
      (rows) => {
        for (const row of rows) if (row?.id) postIds.push(row.id as string);
        return rows.length;
      },
    );
    const takePlaceAway = await placesOfPosts(sc, userId, postIds, { reportsErased: steps.some(({ step: name, ok }) => name === "erase_intel_contributions" && ok), waiting: receipt ? waitingPlaces : null });
    let tombstoned = 0;
    let deleted = 0;
    // Attempt every post independently. A failing tombstone (e.g. the RPC is
    // absent in an under-migrated environment, returning PGRST202/42883) must
    // NOT abort the loop: doing so leaves every not-yet-reached post untouched,
    // including ordinary posts the else-branch would have hard-deleted, while
    // the caller still marks the request completed. Collect per-post failures,
    // keep going, and throw once at the end so the step fails overall and the
    // account is never reported erased with survivors behind it.
    const postFailures: string[] = [];
    for (const postId of postIds) {
      try { await takePlaceAway(postId); // the post is the only way back to a place it put on the shared list, so it waits if that stays
        if (receipt) {
          const { data, error } = await sc.rpc('erase_account_post', { p_actor: userId, p_post_id: postId, ...receipt });
          if (error || data?.postId !== postId || !['deleted', 'tombstoned'].includes(data?.disposition)) {
            throw new Error(error?.message ?? 'Post removal was not confirmed for this request');
          }
          if (data.disposition === 'tombstoned') tombstoned += 1;
          else deleted += 1;
        } else if (await hasThirdPartyInterest(postId)) {
          // One auditable blanking path — see migration 2141. Assembling the
          // UPDATE here would miss a column the day someone adds one; posts has 70.
          const { error: rpcErr } = await sc.rpc("tombstone_post", { p_post_id: postId });
          if (rpcErr) throw new Error(`tombstone_post(${postId}): ${rpcErr.message}`);
          tombstoned += 1;
        } else {
          must(await sc.from("posts").delete().eq("id", postId), `delete post ${postId}`);
          deleted += 1;
        }
      } catch (e) {
        postFailures.push((e as Error).message);
      }
    }
    tombstonedCounts.posts = tombstoned;
    deletedCounts.posts = deleted;
    if (postFailures.length > 0) {
      throw new Error(
        `${postFailures.length} of ${postIds.length} post(s) failed to erase: ${postFailures.join("; ")}`,
      );
    }
  });

  // A partial read or a lost write response must never reach Auth. The next
  // explicitly authorized attempt enumerates only still-authored posts.
  if (!postsOk) return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };

  // Directly deleting parent comments cascades other people's replies. 4378
  // detaches retained parents and clears standalone rows in one transaction.
  const commentsOk = await step(steps, 'delete_posts_comments', async () => {
    const { data, error } = await sc.rpc('erase_account_post_comments', {
      p_actor: userId, p_content_only: !!opts.contentOnly,
      ...(receipt ?? { p_admin: null, p_request: null, p_token: null, p_generation: null, p_policy: null, p_worker: null }),
    });
    if (error || data !== true) throw new Error('Post comment cleanup unconfirmed');
  });
  if (!commentsOk) {
    warnings.push('Post comments may remain');
    return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  }

  // messages CASCADEs to message_translations (decrypted/translated copies)
  // and saved_messages. This is the "message ciphertext" the policy promises
  // to remove.
  // Clear the source before purging messages. An introduction already holding
  // the request row finishes before the purge. A delayed one sees no text.
  const previewOk = await step(steps, "erase_request_previews", async () => {
    must(await sc.from("message_requests").update({ preview_text: null }).eq("sender_id", userId), "erase request previews");
  });
  if (!previewOk) warnings.push("message request previews may remain");
  const msgOk = await step(steps, "delete_messages", async () => {
    must(await lasting.delete_messages(), "delete messages");
  });
  if (!msgOk) warnings.push("message ciphertext may remain");

  // ── Provider erasure FIRST, then our rows. The order is the requirement ────
  //
  // verified-foundation-plan.md V-7: "Account-deletion flow calls
  // `provider.requestProviderDeletion()` THEN deletes the user's
  // `identity_verifications` rows."
  //
  // The row holds the only handles anyone has on the provider's copy of the
  // government-ID check. The delete below destroys them, so without the journal
  // that line the images at Stripe or Persona are unredactable — by us and by
  // the user, permanently. Until now this step did not exist at all:
  // `requestProviderDeletion` was declared, stubbed, mapped for both vendors in
  // comments, and called from nowhere, so erasure removed our opaque reference
  // and left the document with the vendor.
  //
  // A provider that is down does not stop the steps below: the right to have
  // Portava's copy deleted does not depend on a third party being up. It does
  // stop the end: confirm_identity_provider_erasure keeps the sign-in identity,
  // and with it the only record that names a copy nobody confirmed. Content-only
  // removal has no such record or stop, so there the step's message keeps the
  // refs, which may be all that is left once the rows below are gone, and the
  // warning carries them to the caller.
  let providerErasureRefs: string[] = [], keepReferenceRows = false, readIds: string[] = [];
  const provErasureOk = await step(steps, "request_provider_verification_deletion", async () => {
    const r = await requestProviderDeletionForUser(sc, userId, undefined, vendorJournal, (ids) => { readIds = ids; }).catch((err) => { providerErasureRefs = unresolvedReferences(err); keepReferenceRows = Boolean(receipt) && mustKeepReferences(err); throw err; });
    providerErasureRefs = r.refs;
    return r.requested;
  });
  if (!provErasureOk) {
    warnings.push(
      providerErasureRefs.length > 0
        ? vendorJournal ? `the identity provider did not confirm that it erased ${providerErasureRefs.length} copy or copies of an identity check. Where it never answered, only its own reference is kept, without this person` : `provider copy of identity verification may remain; redact by hand: ${providerErasureRefs.join(", ")}`
        : "provider copy of identity verification may remain (references unavailable — see the step error)",
    );
  } if (keepReferenceRows) { warnings.push('An identity provider request could not be confirmed as recorded, so this attempt did not send it and kept its row. If it was recorded after all, the next attempt does not send it either, and somebody has to check with the provider'); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; }

  // Verification rows: provider reference, over-18 flag, document country.
  const verOk = await step(steps, "delete_identity_verifications", async () => {
    if (!vendorJournal) must(await sc.from("identity_verifications").delete().eq("user_id", userId), "delete identity_verifications");
    // A verification started since the read was never asked about. Its row stays
    // for confirm_identity_provider_erasure, which stops for it.
    else for (const ids of readIds.length > 0 ? chunkIds(readIds) : [readIds]) must(await sc.from("identity_verifications").delete().eq("user_id", userId).in("id", ids), "delete identity_verifications");
  });
  if (!verOk) warnings.push("identity verification rows may remain");

  // ── Memory UGC rows (audit MEM·H2) ────────────────────────────────────────
  // The user's trip Memories and everything hanging off them. memory_items,
  // memory_tags, memory_likes and memory_saves all FK memories(id) ON DELETE
  // CASCADE, but — like every other table here — they are cleared explicitly so
  // the erasure is provable in the cascade test and independent of any one FK
  // staying ON DELETE CASCADE. Owned children first (keyed by the memory ids
  // collected above), then SEPARATELY the footprint this user left on OTHER
  // people's memories (likes/saves they made, tags OF them), which no
  // memory-scoped delete would reach, and finally the memories rows themselves.
  // memories is swept by owner_id with NO state filter, so soft-deleted
  // (state='deleted') memories left behind by DELETE /memories/:id go too.
  if (memoryIds.length > 0) {
    // CHUNKED, and it has to be: the id list used to be capped at one page by
    // the very defect this change fixes, so `.in(memoryIds)` was short by
    // accident. Paginating the collection removed that accidental ceiling, and
    // an unchunked `.in()` over thousands of uuids is a query string long
    // enough to be rejected — which would turn a fixed read into a failed
    // delete. One chunk for every realistic account, so the op sequence is
    // unchanged for everyone the old code happened to serve correctly.
    const ownedMemoryDeletes: Array<{ name: string; run: (ids: string[]) => PromiseLike<{ error?: any }> }> = [
      { name: "delete_memory_items",       run: (ids) => sc.from("memory_items").delete().in("memory_id", ids) },
      { name: "delete_memory_tags_owned",  run: (ids) => sc.from("memory_tags").delete().in("memory_id", ids) },
      { name: "delete_memory_likes_owned", run: (ids) => sc.from("memory_likes").delete().in("memory_id", ids) },
      { name: "delete_memory_saves_owned", run: (ids) => sc.from("memory_saves").delete().in("memory_id", ids) },
    ];
    for (const d of ownedMemoryDeletes) {
      const ok = await step(steps, d.name, async () => {
        for (const ids of chunkIds(memoryIds)) must(await d.run(ids), d.name);
      });
      if (!ok) warnings.push(`${d.name.replace(/^delete_/, "")} rows may remain`);
    }
  }
  const memoryFootprintDeletes: Array<{ name: string; run: () => PromiseLike<{ error?: any }> }> = [
    { name: "delete_memory_likes_by_user", run: () => sc.from("memory_likes").delete().eq("user_id", userId) },
    { name: "delete_memory_saves_by_user", run: () => sc.from("memory_saves").delete().eq("user_id", userId) },
    { name: "delete_memory_tags_of_user",  run: () => sc.from("memory_tags").delete().eq("tagged_user_id", userId) },
  ];
  for (const d of memoryFootprintDeletes) {
    const ok = await step(steps, d.name, async () => { must(await d.run(), d.name); });
    if (!ok) warnings.push(`${d.name.replace(/^delete_/, "")} rows may remain`);
  }
  const memOwnOk = await step(steps, "delete_memories", async () => {
    must(await sc.from("memories").delete().eq("owner_id", userId), "delete memories");
  });
  if (!memOwnOk) warnings.push("memories rows may remain");

  // ── 3b. Content the posts/messages cascades do not reach ──────────────────
  // Because the profile row survives as a tombstone, none of the FK cascades
  // hanging off profiles(id) ever fire — every one of these tables has to be
  // cleared by hand (merged from the old services/accountDeletion.ts cascade).
  // One failing table records its own step and never aborts the rest.
  const contentDeletes: Array<{ name: string; run: () => PromiseLike<{ error?: any }> }> = [
    // Outstanding phone-verification challenges. These carry a phone number and
    // a live credential hash. The FK to profiles is ON DELETE CASCADE, but this
    // service keeps an anonymised TOMBSTONE profile rather than deleting the
    // profiles row, so that cascade never fires — the rows must be cleared here
    // by hand like every other user-keyed table.
    { name: "delete_phone_challenges", run: () => sc.from("phone_verification_challenges").delete().eq("user_id", userId) },
    // Stories + engagement the user left on OTHER users' stories.
    { name: "delete_story_reactions", run: () => sc.from("story_reactions").delete().eq("user_id", userId) },
    { name: "delete_story_replies",   run: () => sc.from("story_replies").delete().eq("user_id", userId) },
    { name: "delete_story_views",     run: () => sc.from("story_views").delete().eq("viewer_id", userId) },
    { name: "delete_stories",         run: () => sc.from("stories").delete().eq("owner_id", userId) },
    // The user's own interactions on other users' posts (deleting the user's
    // posts above only cascades children OF those posts, not these rows).
    { name: "delete_post_reactions",  run: () => sc.from("post_reactions").delete().eq("user_id", userId) },
    { name: "delete_post_shares",     run: () => sc.from("post_shares").delete().eq("user_id", userId) },
    { name: "delete_post_saves",      run: () => sc.from("post_saves").delete().eq("user_id", userId) },
    { name: "delete_posts_likes",     run: () => sc.from("posts_likes").delete().eq("user_id", userId) },
    { name: "delete_comment_likes",   run: () => sc.from("comment_likes").delete().eq("user_id", userId) },
    // Reviews authored by the user.
    { name: "delete_reviews",         run: () => sc.from("reviews").delete().eq("reviewer_id", userId) },
    // Hidden gems: saves first (FK), then authored submissions.
    { name: "delete_hidden_gem_saves", run: () => sc.from("hidden_gem_saves").delete().eq("user_id", userId) },
    { name: "delete_hidden_gems",      run: lasting.delete_hidden_gems },
    // Gem-visit check-ins store raw lat/lng; the FK to the tombstoned profile
    // never cascades, so clear them by hand (audit TRAIL·F3).
    { name: "delete_hidden_gem_visits", run: () => sc.from("hidden_gem_visits").delete().eq("user_id", userId) },
    // Saved items across the various save surfaces.
    { name: "delete_saved_places",    run: () => sc.from("saved_places").delete().eq("user_id", userId) },
    { name: "delete_user_saves",      run: () => sc.from("user_saves").delete().eq("saver_id", userId) },
    { name: "delete_wishlist_places", run: () => sc.from("wishlist_places").delete().eq("user_id", userId) },
    { name: "delete_event_saves",     run: () => sc.from("event_saves").delete().eq("user_id", userId) },
    // Follow graph, both directions.
    { name: "delete_follows_outgoing", run: () => sc.from("user_follows").delete().eq("follower_id", userId) },
    { name: "delete_follows_incoming", run: () => sc.from("user_follows").delete().eq("following_id", userId) },
    // Compass personal content + a projection source. compass_memories ("Teach My
    // Compass" statements) and compass_conversations (full chat history) are the
    // most literally personal text in the product and survived deletion (audit
    // MEM·H1). compass_user_preferences is one of the two sources the memory
    // projector re-enumerates a deleted user from (audit MEM·C1) — clearing it
    // removes that branch (the graph-edge branch is closed separately by the
    // project_all_memory deleted-account filter). erase_memory_for_user below
    // covers only the 2183 memory_* contract tables, not these.
    { name: "delete_compass_memories",      run: lasting.delete_compass_memories },
    { name: "delete_compass_conversations", run: () => sc.from("compass_conversations").delete().eq("user_id", userId) },
    { name: "delete_compass_user_preferences", run: () => sc.from("compass_user_preferences").delete().eq("user_id", userId) },
    // ── Passport / Wall owner-scoped tables (migrations 2260 / 2261 / 2271) ────
    // Each is `user_id REFERENCES profiles(id) ON DELETE CASCADE`, so its header
    // implies profiles-cascade erasure — but the deletion keeps an anonymised
    // TOMBSTONE profile rather than deleting profiles(id), so that cascade never
    // fires (the same mistake 2172/2170/2187 made for consent/reward-ledger/
    // derived-memory, corrected by 2203/2204/2190). Left alone, the rows survive
    // account deletion as orphaned personal data keyed to the tombstoned uuid.
    // None is append-only, so a direct scoped delete keyed by user_id clears each;
    // service_role already holds DELETE on all three (2260/2271 grant it
    // explicitly, 2261 inherits it from the Supabase default privileges), so no
    // grant migration is needed.
    //   availability_windows      — §8 Open-to-Plans / temporary-intent windows.
    //   passport_travel_dna_prefs — §19 Travel-DNA Show/Hide/Not-Me control state.
    //   wall_session_intents      — §17 typed Wall session intent (stores a
    //                               raw_text echo of what the user typed).
    { name: "delete_availability_windows", run: () => sc.from("availability_windows").delete().eq("user_id", userId) },
    { name: "delete_travel_dna_prefs",     run: () => sc.from("passport_travel_dna_prefs").delete().eq("user_id", userId) },
    { name: "delete_wall_session_intent",  run: () => sc.from("wall_session_intents").delete().eq("user_id", userId) },
    //   event_passport_shares     — §25/§31 temporary event Passport shares
    //                               (migration 2294). Each row names an event
    //                               the user attended, so it is personal data;
    //                               same tombstone-cascade problem as above.
    { name: "delete_event_passport_shares", run: () => sc.from("event_passport_shares").delete().eq("user_id", userId) },
  ];
  for (const d of contentDeletes) {
    const ok = await step(steps, d.name, async () => {
      must(await d.run(), d.name);
    });
    if (!ok) warnings.push(`${d.name.replace(/^delete_/, "")} rows may remain`);
  }

  // Devices + E2EE key packages. key_packages FKs devices via device_id, so
  // collect device ids and clear key_packages FIRST, then the devices rows.
  //
  // THE DEVICE READ IS PAGED. It used to carry `.limit(5000)`, which is a
  // no-op dressed as a bound: 5000 is ABOVE the project's db-max-rows, so the
  // server capped the read at 1000 anyway and the surplus devices' key_packages
  // survived — while the step reported ok. A limit that cannot take effect is
  // worse than no limit at all, because it reads as a deliberate decision and
  // stops anyone looking further. Only reachable past 1000 devices, so no real
  // account has hit it; it is fixed because the next reader should not have to
  // re-derive that it was inert.
  //
  // CHUNKED, because paging removed the ceiling: the id list feeds
  // `.in("device_id", …)`, whose list rides in the URL. Unchunked, a heavy
  // account's request would now be long enough to be rejected — turning a
  // silently-short delete into a failed one. Same 200-uuid chunk as the memory
  // ids, which is one chunk for every account that exists.
  const kpOk = await pagedRowStep(steps, warnings, { name: "delete_key_packages", subject: "key_packages rows" }, async (readAll) => {
    const deviceIds: string[] = [];
    await readAll(
      () => sc.from("devices").select("id").eq("user_id", userId).order("id", { ascending: true }),
      (rows) => {
        for (const row of rows) if (row?.id) deviceIds.push(row.id as string);
        return rows.length;
      },
    );
    if (deviceIds.length === 0) return 0;
    for (const ids of chunkIds(deviceIds)) {
      must(await sc.from("key_packages").delete().in("device_id", ids), "delete key_packages");
    }
    return deviceIds.length;
  });
  const devOk = await step(steps, "delete_devices", async () => {
    must(await sc.from("devices").delete().eq("user_id", userId), "delete devices");
  });
  if (!devOk) warnings.push("devices rows may remain");
  async function eraseReportsAndNotices(): Promise<void> { // it runs before the posts, see there. It stands here, because documents cite these lines
  // ── Sensing revocation lineage reach (census-sensing S112) — READ-ONLY ─────
  // `erase_intel_contributions` below is the one production revocation of
  // canonical intel evidence. §18.4's lineage says a revocation reaches the
  // session and memory stages, and `sessionRevocationReach` answers WHICH
  // records rest on the erased evidence — but nothing ever asked it in
  // production. This step asks, BEFORE the erase removes the observations the
  // question is keyed on. It deletes nothing and never serves another
  // account's ids; it hands the deletion record counts and the stages touched.
  // Subject-level and over-inclusive on purpose, and the memory half is empty
  // because nothing persists `claim_refs` — see sensingRevocationReach.ts.
  // Fail-closed: an unreadable precondition fails the step and warns, per
  // failOpenAccountDeletionReads. Non-fatal: the erase still runs.
  let sensingReach: SensingRevocationReachOutcome | null = null;
  await pagedRowStep(
    steps,
    warnings,
    { name: "sensing_revocation_reach", subject: "sensing lineage reach — sessions resting on the erased evidence" },
    async (readAll) => {
      const reach = await enumerateSensingRevocationReach(sc, userId, readAll);
      sensingReach = reach;
      logger.info(
        {
          // Only aggregate reach belongs in operational logs.
          via: reach.via,
          identities: reach.identities,
          observations: reach.observations,
          subjects: reach.subjects,
          snapshots: reach.snapshots,
          snapshotsExact: reach.snapshotsExact,
          provenance: reach.provenance,
          sessionsConsidered: reach.sessionsConsidered,
          sessionsReached: reach.sessionsReached,
          ownSessionsExcluded: reach.ownSessionsExcluded,
          memoriesConsidered: reach.memoriesConsidered,
          memoriesReached: reach.memoriesReached,
          ownMemoriesExcluded: reach.ownMemoriesExcluded,
          stagesReached: reach.stagesReached,
          memoryStore: reach.memoryStore,
        },
        "executeAccountDeletion: sensing revocation reach enumerated before erase_intel_for_actor",
      );
      return reach.sessionsReached;
    },
  );

  // Notifications received AND ones naming the user as actor, plus push
  // registration rows; then search history.
  const tailDeletes: Array<{ name: string; run: () => PromiseLike<{ error?: any }> }> = [
    { name: "delete_notifications_user",  run: () => sc.from("notifications").delete().eq("user_id", userId) },
    { name: "delete_notifications_actor", run: lasting.delete_notifications_actor },
    { name: "delete_notification_devices", run: () => sc.from("notification_devices").delete().eq("user_id", userId) },
      // IG-02 intelligence contributions. Routed through the SECURITY DEFINER
      // erasure function rather than a direct .delete(): the intel tables are
      // append-only, and their triggers permit DELETE only inside a transaction
      // that has declared an erasure — which PostgREST cannot do on its own.
      // Derived claims/snapshots are intentionally not deleted; they are
      // aggregate beliefs about a place and are recomputed.
      { name: "erase_intel_contributions", run: lasting.erase_intel_contributions },
      // IG-02 contribution consent (migration 2172). NOT append-only, so cleared
      // with a direct scoped delete rather than the erasure RPC. Its ON DELETE
      // CASCADE to profiles never fires — the deletion keeps an anonymised
      // tombstone profile rather than deleting the row (migration 2172's header
      // assumed the cascade would erase it; it cannot, the same mistake 2187 made
      // for derived memory and 2190 corrected). 2203 grants service_role DELETE on
      // the table so this step actually removes the row. Keyed by user_id (the PK).
      { name: "delete_intel_consent", run: () => sc.from("intel_contribution_consent").delete().eq("user_id", userId) },
      // IG-10 non-cash reward ledger (migration 2170). Keyed by actor_id →
      // profiles(id) ON DELETE CASCADE, but that cascade never fires under the
      // tombstone (same as consent above), so a departed contributor's earning
      // rows — actor_id + qiu + earned_units + source + timestamps — would survive
      // as orphaned personal data while the observations that earned them were
      // erased by erase_intel_for_actor. The ledger is append-only by grant (no
      // DELETE-blocking trigger), so a direct scoped delete clears it; migration
      // 2204 grants service_role the DELETE this needs. Non-cash (cash_amount = 0
      // enforced), so no financial-retention reason to keep it.
      { name: "delete_intel_reward_ledger", run: () => sc.from("intel_reward_ledger").delete().eq("actor_id", userId) },
    { name: "delete_search_history",      run: () => sc.from("search_history").delete().eq("user_id", userId) },
  ];
  for (const d of tailDeletes) {
    const ok = await step(steps, d.name, async () => {
      must(await d.run(), d.name);
    });
    if (!ok) warnings.push(`${d.name.replace(/^delete_/, "")} rows may remain`);
  }

  // ── The EFFECT of the erase on derived state (S112, census-sensing §26) ────
  // erase_intel_for_actor removed the observations; the snapshots that rested
  // on them still serve until this runs. Recompute every affected (subject,
  // zone) from the evidence that remains, then retract any snapshot that still
  // names an erased observation. Runs ONLY after a successful erase (a failed
  // erase leaves the evidence in place, so the state is still true) and only
  // when the reach found something to act on. Non-fatal: the deletion proceeds,
  // and the receipt carries the count; a retraction that could not be written
  // is warned about by name.
  const eraseStep = steps.find((s) => s.step === "erase_intel_contributions");
  // Assigned inside the step's closure, which TypeScript's flow analysis cannot see.
  const reachForRecompute = sensingReach as SensingRevocationReachOutcome | null;
  if (eraseStep?.ok && reachForRecompute && reachForRecompute.affected.length > 0) {
    const recomputeOk = await step(steps, "recompute_intel_snapshots_after_erase", async () => {
      const r = await recomputeSnapshotsAfterErasure(sc, reachForRecompute.affected, reachForRecompute.observationIds, new Date());
      logger.info({ ...r, affected: reachForRecompute.affected.length, provenance: reachForRecompute.provenance }, "executeAccountDeletion: derived intel state recomputed after erase_intel_for_actor");
      if (r.retractionFailures > 0) throw new Error(`${r.retractionFailures} retraction(s) could not be written`);
      return r.retracted;
    });
    if (!recomputeOk) warnings.push("derived intel snapshots may still rest on erased observations");
  }
  // The memory stage (3314), after the snapshots: other accounts' memories are
  // RETAINED, and every reference they hold to a snapshot this erasure withdrew
  // is removed and the removal recorded. Runs after the recompute so a snapshot
  // that was REWRITTEN (and still stands) keeps its references.
  if (eraseStep?.ok && reachForRecompute && reachForRecompute.affectedMemories.length > 0) {
    const lineageOk = await step(steps, "prune_memory_lineage_after_erase", async () => {
      const m = await pruneMemoryLineageAfterErasure(sc, reachForRecompute.affectedMemories, reachForRecompute.observationIds, new Date());
      logger.info({ ...m }, "executeAccountDeletion: memory lineage pruned after erase_intel_for_actor");
      if (m.failures > 0) throw new Error(`${m.failures} memory lineage update(s) failed or still name withdrawn evidence`);
      return m.refsRemoved;
    });
    if (!lineageOk) warnings.push("derived memories may still reference withdrawn evidence");
  }
  }
  // ── IG mission-candidate acceptance (migration 2167) ──────────────────────
  // intel_mission_candidates.accepted_by names the contributor who accepted a
  // dispatched mission. The column is `uuid REFERENCES profiles(id) ON DELETE
  // SET NULL`, so the FK's declared intent is: when the profile goes away, NULL
  // the identifier and keep the ops row. That SET NULL never fires — the deletion
  // keeps an anonymised TOMBSTONE profile rather than deleting profiles(id), so no
  // profiles-keyed cascade or SET-NULL ever runs (the same mistake 2172/2170/2187
  // made for consent/reward-ledger/derived-memory, corrected by 2203/2204/2190).
  // The departed user's uuid would otherwise survive here as a residual identifier
  // in an operational record, still joinable to that uuid across tables, while the
  // contributions the mission produced were already erased by erase_intel_for_actor.
  //
  // This is a SET NULL, NOT a delete: the row is a city-scoped ops record with no
  // other user-identifying column, so it is retained and only the identifier is
  // removed — exactly what the FK declared. UPDATE was already granted to
  // service_role by 2167; migration 2211 reaffirms it so this step's authority is
  // explicit and drift-tolerant. Non-fatal, matching the surrounding intel steps.
  const missionOk = await step(steps, "null_intel_mission_accepted_by", async () => {
    must(
      await sc.from("intel_mission_candidates").update({ accepted_by: null }).eq("accepted_by", userId),
      "null intel_mission_candidates.accepted_by",
    );
  });
  if (!missionOk) warnings.push("intel_mission_candidates.accepted_by may still name the deleted user");

  // ── Process-local presence estimates (owner decision A) ────────────────────
  // presence/fusion/store retains the account's last admitted presence
  // estimates — every source, every consent scope — for up to their TTL, in
  // THIS process's memory and nowhere else. The row deletions above do not
  // reach it, so it is told directly. Not a `step`: it touches no table and
  // cannot fail. NOT recorded in the receipt's counts either: those are
  // durable deletions, and this is one process's cache — another instance's
  // copy ages out on its own TTL, and every fused read re-derives from the
  // rows this run deletes. Logged, so the run still says what it dropped.
  logger.info(
    { revokedPresenceEstimates: presenceFusion.revokeSubject(userId) },
    "executeAccountDeletion: process-local presence estimates revoked",
  );

  // ── Derived memory (FATAL on failure) ─────────────────────────────────────
  // memory_projections / memory_events / memory_feedback hold derived facts about
  // the user (places visited, people followed, inferred preferences). They are
  // purged EXPLICITLY here and deliberately NOT left to a foreign-key cascade:
  //   * production's public.profiles has NO foreign key to auth.users at all, and
  //   * this service keeps an ANONYMISED TOMBSTONE profile rather than deleting
  //     the row, so a profiles-keyed cascade could never fire even if the FK
  //     existed. Migration 2187 assumed otherwise; 2190 corrects it.
  // Routed through the SECURITY DEFINER erase_memory_for_user so the purge is one
  // atomic, idempotent statement — the same shape as erase_intel_for_actor above.
  // FATAL: leaving derived personal memory behind after a deletion request is a
  // privacy failure, so it aborts the run rather than recording a warning. The
  // request stays retryable and the function is idempotent, so a retry is safe.
  const memoryOk = await step(steps, "erase_derived_memory", async () => {
    must(await sc.rpc("erase_memory_for_user", { p_user_id: userId }), "erase_memory_for_user");
  });
  if (!memoryOk) {
    warnings.push("derived memory may remain — deletion aborted before profile anonymisation; retry is safe");
    return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  }

  // ── Layover (census-layover L163; lead ruling 2026-10-07 under OD-MAP-4) ──
  // FATAL, like derived memory: a traveller's sessions say where they were and
  // when, and leaving them behind a deleted account is a privacy failure, not a
  // warning. Every step is idempotent, so a retry is safe.
  //   1. layover_events is the decision ledger. OD-MAP-4: "Keep a pseudonymized,
  //      access-restricted audit record for up to 12 months, then delete it."
  //      With migration 3621 applied, the rows lose their user and session, get
  //      one random pseudonym for this deletion and a retain_until 365 days out
  //      (never past 12 months; lib/layoverAuditRetentionScheduler.ts deletes
  //      them then), and their metadata is emptied. Without 3621 the columns do
  //      not exist (42703 / PGRST204): the events go with their sessions in
  //      step 3 through 0127's cascade, which is erasure — inside OD-MAP-4's
  //      ceiling, never past it.
  //   2. Crew memberships in OTHER travellers' crews (2984).
  //   3. The sessions. Every other layover table hangs off a session ON DELETE
  //      CASCADE (stops, recommendations, presence, constraints, budgets, return
  //      plans, checkpoints, outcomes, certified computations, crews created on
  //      the session). Step 3 never runs after a failed step 1: with 3621
  //      applied, the session FK is SET NULL, so deleting a session whose
  //      events were not pseudonymised would leave them NAMED and sessionless.
  const layoverPseudonym = randomUUID();
  const lp = layoverEventPseudonymPatch(executedAt, layoverPseudonym); // the one pseudonymisation (lib/layoverEventPseudonymisation.ts)
  const layoverEventsOk = await step(steps, "pseudonymise_layover_events", async () => {
    const res = await sc
      .from("layover_events")
      .update({
        user_id: lp.user_id,
        session_id: lp.session_id,
        erasure_pseudonym: lp.erasure_pseudonym,
        pseudonymised_at: lp.pseudonymised_at,
        retain_until: lp.retain_until,
        metadata: lp.metadata,
      })
      .eq("user_id", userId);
    if (res?.error && isMissingLayoverAuditColumn(res.error)) return 0; // 3621 not applied: erased with the sessions below
    must(res, "pseudonymise layover_events");
    return undefined;
  });
  const layoverCrewOk = layoverEventsOk && await step(steps, "delete_layover_crew_memberships", async () => {
    const res = await sc.from("layover_crew_members").delete().eq("user_id", userId);
    if (res?.error && isMissingSensingRelation(res.error)) return 0; // 2984 not applied here
    must(res, "delete layover_crew_members");
    return undefined;
  });
  const layoverSourcesOk = layoverCrewOk && await step(steps, "anonymise_layover_objective_sources", () => anonymiseLayoverObjectiveSources(sc, userId)); const layoverSessionsOk = layoverSourcesOk && await step(steps, "delete_layover_sessions", async () => {
    must(await sc.from("layover_sessions").delete().eq("user_id", userId), "delete layover_sessions");
  });
  if (!layoverSessionsOk) {
    warnings.push("layover sessions and events may remain — deletion aborted before profile anonymisation; retry is safe");
    return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  }

  if (opts.contentOnly) {
    await step(steps, "confirm_account_media_empty", () => assertAccountMediaEmpty(sc, userId));
    return { ok: steps.every((s) => s.ok), userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  }

  // ── Sensing capability state (migration 2956) ─────────────────────────────
  // FK cascades cannot reach this. Deletion here ends in a TOMBSTONE profile
  // row, not a deleted one, so `actor_id` stays referentially valid and
  // intel_sensing_credentials / intel_sensing_device_eligibility survive the
  // cascade intact — a device-linked token digest and an eligibility grant
  // belonging to an account that no longer exists. Erase both explicitly.
  //
  // FATAL, like erase_derived_memory above and for the same reason: leaving a
  // live sensing capability behind a deleted account is a privacy failure, not a
  // warning. The step is idempotent, so a retry is safe.
  const sensingOk = await step(steps, "erase_sensing_credentials_and_devices", async () => {
    let removed = 0;
    for (const table of ["intel_sensing_credentials", "intel_sensing_device_eligibility"]) {
      const result = await sc.from(table).delete().eq("actor_id", userId);
      if (result?.error && isMissingSensingRelation(result.error)) continue;
      must(result, `delete ${table}`);
      removed += 1;
    }
    return removed;
  });
  if (!sensingOk) {
    warnings.push("sensing capability state may remain — deletion aborted before profile anonymisation; retry is safe");
    return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  }

  // 4008 points at profiles, but account deletion retains a tombstone, so its
  // ON DELETE CASCADE never runs. Erase both private map records explicitly.
  // A returned error keeps deletion pending rather than retaining a home/work
  // protection or recent navigation intent behind a completed deletion.
  const mapPrivacyOk = await step(steps, "erase_private_map_controls", async () => {
    must(await sc.from("map_navigation_contributions").delete().eq("user_id", userId), "delete map navigation contributions");
    must(await sc.from("map_personal_protected_places").delete().eq("owner_user_id", userId), "delete map personal protected places");
  });
  if (!mapPrivacyOk) {
    warnings.push("private map controls may remain — deletion aborted before profile anonymisation; retry is safe");
    return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  }

  const mediaEmpty = await step(steps, "confirm_account_media_empty", () => assertAccountMediaEmpty(sc, userId));
  if (!mediaEmpty) {
    warnings.push("Media cleanup changed or unreadable — the account deletion is unfinished; retry is safe");
    return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  }

  // ── 4. Anonymise the tombstone profile (FATAL on failure) ─────────────────
  const profileOk = await step(steps, "anonymise_profile", async () => {
    must(
      await sc
        .from("profiles")
        .update({
          // NOT `null`. public.profiles.handle is `text NOT NULL UNIQUE`, so
          // nulling it raised 23502 and — because this step is FATAL — aborted
          // the deletion before step 5 removed the auth user. Every content step
          // above had already succeeded, so the outcome was the exact inverse of
          // a deletion: the user's content destroyed, their email retained, and
          // the request left pending to retry and fail identically forever.
          //
          // Derived from userId so it is UNIQUE (the index demands it) and
          // deterministic (a retry rewrites the same value, keeping this step
          // idempotent like every other one). This leaks nothing new: the
          // tombstone row is keyed by that same uuid as its primary key.
          handle: `deleted_${userId.replace(/-/g, "")}`,
          username: null,
          display_name: "Deleted User",
          name: "Deleted User",
          full_name: null,
          bio: null,
          avatar_url: null,
          cover_photo_url: null,
          home_city: null,
          home_country: null,
          current_city: null,
          account_status: "deleted",
        })
        .eq("id", userId),
      "anonymise profile",
    );
  }); invalidateUserAuthCache(userId); // account_status is now (or may be) "deleted": this instance forgets the account (lib/hotPathCache.ts)

  if (!profileOk) {
    logger.error({ failedSteps: steps.filter(s => !s.ok).map(s => s.step) }, "executeAccountDeletion: profile anonymisation failed — aborting");
    return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  }

  const mediaBeforeAuth = await step(steps, "confirm_account_media_before_auth", async () => { await assertAccountMediaEmpty(sc, userId); await assertNoGeneratedMedia(sc, userId); });
  if (!mediaBeforeAuth) {
    warnings.push("Media cleanup changed or unreadable — auth deletion withheld and the account deletion is unfinished");
    return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  }

  // Write account state before auth deletion: canonical profiles cascade from
  // auth.users, so a later insert would reference a profile that no longer exists.
  const accountStateOk = await step(steps, "mark_account_state", async () => {
    must(
      await sc.from("user_account_states").upsert(
        {
          user_id: userId,
          state: "deleted",
          reason: opts.reason ?? "Account deletion executed",
          set_by: opts.actorId,
          created_at: executedAt,
        },
        { onConflict: "user_id,state" },
      ),
      "user_account_states upsert",
    );
  });

  if (!accountStateOk) return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };

  // 0071 refuses to delete a default Saved collection so nobody removes one by
  // accident. It refuses the identity cascade too, after everything else is gone.
  // Unset the flag, as the guard itself instructs, and the cascade takes the row.
  const collectionOk = await step(steps, "release_default_collection", async () => {
    await releaseDefaultCollection(sc, userId);
  });
  if (!collectionOk) return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };

  // A shared post kept for other people's replies still points at its share
  // record, which goes with the account. That key is checked at commit, after
  // the dispatch, so let go of it first.
  if (!await step(steps, "release_kept_profile_shares", () => releaseKeptProfileShares(sc, userId))) return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  if (!await step(steps, "carry_out_approved_rulings", async () => rowsIn(await carryOutApprovedRulings(sc, userId, { request: deletionRequestId!, token: executionToken! }, 'last')))) { warnings.push(rulingStopped(steps.at(-1)?.error, 'last')); return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; } if (!await step(steps, "confirm_lasting_removals", () => assertLastingRemovals(steps))) return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  // Every named step has run by now, whatever a vendor did. Rows with no step of
  // their own go with the sign-in identity, and so do the records that tie a vendor's
  // copy to the person. A refusal stops here; silence keeps a reference without them.
  if (!await step(steps, "confirm_identity_provider_erasure", () => settleVendorCopies(sc, userId, vendorJournal!))) return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  // A request that was let in just before the claim may have finished since. Most of what it saved goes
  // with the identity. What would stay for good, or would keep the identity from going, is removed again.
  if (!await step(steps, "erase_late_records", () => eraseLateRecords(sc, userId, { request: deletionRequestId!, token: executionToken! }))) return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  if (!await eraseUnnamedFiles(sc, userId, receipt!, steps, warnings, deletedCounts)) return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts }; // the last one before the fence: what arrived until now is found too
  // Fence the sole Auth dispatch before it can erase the profile FK. A lost
  // acknowledgement leaves this receipt executing; neither a clock nor retry
  // may authorize another Auth write.
  const prepared = await step(steps, "prepare_auth_deletion", async () => {
    await refuseHeldAccount(sc, userId);
    await eraseLateRecords(sc, userId, { request: deletionRequestId!, token: executionToken! }); await assertAccountMediaEmpty(sc, userId); await assertNoGeneratedMedia(sc, userId); // all once more: what runs between the look above and this takes time. The database refuses to remove the identity while a media record is there, and a generated draft would stay for good
    const result = must(heldOrReply(await sc.rpc('prepare_account_auth_deletion', {
      p_actor: opts.actorId, p_request: deletionRequestId, p_token: executionToken,
      p_generation: opts.generation, p_deleted: remainingDeletionCounts(deletedCounts), p_tombstoned: remainingDeletionCounts(tombstonedCounts),
      p_policy: DELETION_POLICY_VERSION, p_worker: receipt!.p_worker,
    })), 'prepare auth deletion');
    if (result.data !== true) throw new Error('Auth dispatch was not newly authorized; reconcile the existing receipt');
  });
  if (!prepared) return { ok: false, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
  await step(steps, "auth_delete_user", async () => {
    const result = await sc.auth.admin.deleteUser(userId);
    if (result?.error) throw new Error(result.error.message ?? String(result.error));
  });
  invalidateUserAuthCache(userId); // the auth user is gone (or may be): this instance forgets its verified tokens (lib/hotPathCache.ts)
  // An error may describe a lost response after Auth committed. Only current
  // database identity absence plus the bound receipt can settle the outcome.
  const markedOk = await step(steps, "mark_request_completed", async () => {
    await assertAccountMediaEmpty(sc, userId);
    const result = await reconcileAccountDeletion(sc, deletionRequestId!, {
      actorId: opts.actorId, generation: opts.generation!, reason: opts.reason ?? '',
    });
    if (!result.ok) throw new Error(result.error);
  });
  if (!markedOk) warnings.push('Auth deletion outcome is unconfirmed; the executing claim remains held for reconciliation');
  else if (waitingPlaces.length > 0 && !await step(steps, "take_places_of_bookings", () => placesOfBookings(sc, userId, waitingPlaces))) warnings.push("A place that only their posts had added is still on the shared list. The server takes it away by itself, nothing has to be done");
  // Profile visibility just changed — drop any cached Compass Home payload so
  // the deleted account never serves stale personalised content. Lazy import
  // keeps the compass module graph out of this service's import chain.
  try {
    const { invalidateCompassHomeCache } = await import("../../routes/compassHome.js");
    invalidateCompassHomeCache(userId);
  } catch { /* cache invalidation is best-effort */ }

  const ok = profileOk && markedOk;
  logger.info(
    { ok, warningCount: warnings.length, failedSteps: steps.filter((s) => !s.ok).map((s) => s.step) },
    "executeAccountDeletion: finished",
  );

  return { ok, userId, executedAt, steps, warnings, deletedCounts, tombstonedCounts };
}

// census-map §45: the one module that writes an evidence reference is the one that opens it.
import { collectOwnEvidenceObjectKeys } from "../../lib/intelEvidenceCapture.js";

/** Tombstone deletion does not fire3899's profile FK. Keep the public source
 * claim, erase only this curator, and leave failures retryable before finalization.
 * A genuinely absent3899 table has no identifiers to erase; other faults refuse. */
export async function anonymiseLayoverObjectiveSources(sc: any, userId: string): Promise<void> {
  const result = await sc.from("layover_objective_facts").update({ stated_by: null }).eq("stated_by", userId);
  const code = String(result?.error?.code ?? ""), message = String(result?.error?.message ?? "");
  if ((code === "42P01" || code === "PGRST205") && /\blayover_objective_facts\b/.test(message)) return;
  must(result, "anonymise layover objective curator");
}

// ── Post uploads named only by posts.media_urls (2026-10-24) ─────────────────
//
// THE DEFECT. 2083 made post_media canonical for uploads, but POST /posts kept
// writing an upload's bare key (`post-media/<uid>/<ms>.<ext>`) into
// posts.media_urls and creating NO post_media row — fixed going forward, and
// backfilled by migration 3924, in #795. collect_post_media_paths never saw
// those objects, so tombstone_or_delete_posts deleted the row (or blanked
// media_urls through tombstone_post) and the bytes stayed in the private
// bucket. Same class as intel_evidence and the four client-supplied columns
// in the header: row-complete, object-incomplete.
//
// posts.media_thumbnail_url is client-supplied in the same request and names a
// thumbnail of the same upload, so it is collected beside it.
//
// BEFORE AND AFTER #795. Before it lands this is the only collector that sees
// these uploads. After it (and 3924), media_urls holds external references
// only — skipped by the guard — and collect_post_media_paths reads the rows;
// both feed the one removal set, which section 2 de-duplicates. Either way the
// upload's .thumb.jpg / .feed.jpg / .poster.jpg siblings are derived, because
// neither shape of record names them all.
//
// GUARDS. Both columns are client-supplied on main, so every value goes
// through collectOwnedReference: an external URL is skipped, a key naming
// another owner or carrying `..` is refused. No status filter: a soft-deleted
// or tombstoned post's uploads go too, exactly as its post_media rows' do.
// Paged like every other set-returning read in section 1.
async function collectPostUploadReferences(
  sc: any,
  userId: string,
  steps: DeletionStepResult[],
  warnings: string[],
  targets: FileTargets,
): Promise<boolean> {
  return pagedCollectStep(
    steps,
    warnings,
    { name: "collect_post_media_url_paths", subject: "post upload", noun: "references", files: targets },
    (readAll) =>
      readAll(
        () =>
          sc
            .from("posts")
            .select("media_urls, media_thumbnail_url")
            .eq("author_id", userId)
            .order("id", { ascending: true }),
        (rows) => {
          let found = 0;
          for (const row of rows) {
            // An array: one bad element drops only itself (as reviews.photos).
            const urls = Array.isArray(row?.media_urls) ? row.media_urls : [];
            for (const ref of urls) {
              if (collectOwnedReference(ref, userId, targets)) found += 1;
            }
            if (collectOwnedReference(row?.media_thumbnail_url, userId, targets)) found += 1;
          }
          return found;
        },
      ),
  );
}

/**
 * The other columns that name a file (accountFiles.ts), one step each, so a
 * table that cannot be read does not hide the rest. Their rows go with the
 * sign-in identity. Content-only removal keeps that, so it does not come here:
 * a highlight that stays must keep its photo.
 */
async function collectNamedFiles(
  sc: any,
  userId: string,
  steps: DeletionStepResult[],
  warnings: string[],
  targets: FileTargets,
): Promise<void> {
  for (const { table, by, columns, read, order = "id", bare, only, since } of ACCOUNT_FILE_COLUMNS) {
    // A missing table is distinct from an unreadable or mismatched migration receipt.
    // Leave those errors to the ordinary paged collector so deletion cannot lose a file.
    if (since && isAbsentTable((await read(sc).eq(by, userId).limit(1))?.error)) continue;
    await pagedCollectStep(steps, warnings, { name: `collect_${table}_file_paths`, subject: table.replaceAll("_", " "), noun: "references", files: targets }, (readAll) =>
      readAll(
        () => {
          const query = read(sc).eq(by, userId);
          return (only ? query.in(only[0], only[1]) : query).order(order, { ascending: true });
        },
        (rows) => rows.flatMap((row) => columns.flatMap((column) => textsIn(row?.[column])))
          .filter((text) => collectOwnedReference(bare ? `${bare}/${text}` : text, userId, targets)).length,
      ));
  }
}
import { ACCOUNT_FILE_COLUMNS, LASTING_REMOVALS, textsIn } from "./accountFiles.js";
export { uploadSiblings } from "./accountFiles.js";

/** A failed step normally costs nothing: its rows go with the identity. For these
 * few the database only takes the name off, or does nothing, and the text would
 * stay behind a finished deletion with nobody left to ask. So the identity stays,
 * and the next attempt tries again. */
async function assertLastingRemovals(steps: readonly DeletionStepResult[]): Promise<void> {
  const remain = steps.filter(({ step: name, ok }) => !ok && name in LASTING_REMOVALS).map(({ step: name }) => name);
  if (remain.length > 0) throw new Error(`${LASTING_RECORDS}:${remain.join(",")}`);
}

// lib/hotPathCache.ts: deletion ends what THIS instance remembers about the
// account — after the tombstone (an optional-auth route then answers the token
// as anonymous) and after the auth user is deleted (the token then stops
// verifying) — so neither waits out a cached admission here; another instance
// sees both within the cache's 30s bound. Appended at the foot so no cited line moves.
import { invalidateUserAuthCache } from "../../lib/hotPathCache.js";

// ── Claims and receipts left by an attempt that never reported (2026-12-18) ──
// Appended at the foot so no cited line moves.
import { caveatWarnings, earlierCounts, GENERATED_COPY_LEFT, inheritedCaveats, readReceiptStamp, receiptStamp, type ReceiptCaveat } from './receiptEvidence.js';
import { identityRedactionJournal, type IdentityRedactionJournal } from './identityRedactionJournal.js';
import { accountErasureHold, CLAIM_UNCONFIRMED, EARLIER_EVIDENCE_UNREADABLE, ERASURE_HELD, ERASURE_HOLD_UNREADABLE, isAbsentTable, LASTING_RECORDS, ownedIds, PERMANENT_DELETION_PAUSED, RULES_UNAVAILABLE, UNSTARTED_CLAIM_RELEASED } from './erasureHolds.js';
import { mustKeepReferences, settleVendorCopies, unresolvedReferences } from '../identityVerification/providerErasure.js';

const CLAIM_EVIDENCE = 'deletion_request_id, retry_count, worker_version, recovery_verified, deleted_counts';

/** What the receipt says earlier attempts left open. Every receipt this attempt
 * writes carries it on, so it asks twice. No row is unknown, never clean; null is
 * a read that failed. */
async function earlierAttemptCaveats(sc: any, userId: string, requestId: string): Promise<ReceiptCaveat[] | null> {
  for (let tries = 0; tries < 2; tries++) {
    try {
      const { data, error } = await sc.from('user_deletion_requests').select(CLAIM_EVIDENCE).eq('deletion_request_id', requestId).maybeSingle();
      if (!error) return data?.recovery_verified === true && await nothingErasedYet(sc, userId) ? [] : inheritedCaveats(data ?? null);
    } catch { /* asked once more, then unreadable */ }
  }
  return null;
}

/** Every erasing step follows the fence, so its absence proves that no attempt
 * reached one: nobody was asked and nothing was removed. The report reads it the
 * same way. Any doubt keeps what the stamp says. */
async function nothingErasedYet(sc: any, userId: string): Promise<boolean> {
  try {
    const { data, error } = await sc.from('media_event_erasure_fences').select('user_id').eq('user_id', userId).limit(1);
    return !error && Array.isArray(data) && data.length === 0;
  } catch { return false; }
}

/** Without the earlier evidence nothing is erased. The claim left that stamp in
 * place, so it is read once more before this attempt writes its own over it. */
async function runClaimedAttempt(sc: any, userId: string, opts: ExecuteOptions, token: string, requestId: string): Promise<{ inherited: ReceiptCaveat[]; outcome: DeletionOutcome }> {
  const evidence = await earlierAttemptCaveats(sc, userId, requestId);
  if (evidence) {
    const journal = identityRedactionJournal(sc, userId, evidence.includes('identity-requests-unrecorded'));
    const outcome = await executeAccountDeletionSteps(sc, userId, opts, token, requestId, evidence, journal);
    if (!outcome.ok) for (const { answer } of await journal.unstored()) {
      outcome.warnings.push(`The identity provider ${answer === 'accepted' ? 'accepted the erasure of a copy' : 'did not erase a copy'}, and that answer could not be stored. The next attempt reads it as no answer and keeps the provider's reference without this person`);
    }
    return { inherited: evidence, outcome };
  }
  return { inherited: await earlierAttemptCaveats(sc, userId, requestId) ?? inheritedCaveats(null), outcome: { ok: false, userId, executedAt: new Date().toISOString(),
    steps: [{ step: 'read_earlier_attempt', ok: false, error: EARLIER_EVIDENCE_UNREADABLE }], warnings: [], deletedCounts: {}, tombstonedCounts: {} } };
}

/** Holds are read before the claim, just after it, and before the identity goes.
 * A record written by someone else between the last two is met by the third read,
 * after the content is gone. For a Buddy booking, a dispute and an open Trail
 * payment the database asks once more as it records the claim and the last step. */
async function refuseHeldAccount(sc: any, userId: string): Promise<void> {
  const held = await accountErasureHold(sc, userId);
  if (held) throw new Error(held);
}

/** A contribution with no caption is only a pointer to the person's own post or
 * photo. Once that is erased the row would be empty, which the schema refuses, and
 * the refusal would undo the erasure of the post after its objects are gone.
 * A captioned one survives without the name, as 2139 ruled, but only in somebody
 * else's moment. The person's own moment goes with the account, and so does all
 * of it. Their own rows go first: two references emptied on one row make the
 * database check its moment again, which fails if the moment has already gone. */
async function deleteSourcelessContributions(sc: any, userId: string, momentsGo: boolean): Promise<void> {
  const result = await sc.from('shared_moment_contributions').delete().eq('contributor_id', userId).is('caption', null);
  if (isAbsentTable(result?.error)) return;
  must(result, 'delete sourceless moment contributions');
  if (momentsGo) for await (const ids of ownedIds(sc, 'shared_moments', 'owner_id', userId)) {
    must(await sc.from('shared_moment_contributions').delete().eq('contributor_id', userId).in('moment_id', ids), 'delete contributions to own moments');
  }
}

async function releaseKeptProfileShares(sc: any, userId: string): Promise<void> {
  for await (const ids of ownedIds(sc, 'post_destination_references', 'owner_id', userId)) {
    must(await sc.from('posts').update({ post_reference_id: null }).in('post_reference_id', ids), 'release kept profile shares');
  }
}

/** Objects that may remain are named only by rows deleted in later steps. Most of
 * those deletes write no receipt, so store the caveat first. The existing 4376
 * owner writes the stamp; repeating it erases only what arrived since. An attempt
 * may have stored a name and stopped before the stamp, so a name that is settled now
 * is let go under a clean receipt too. Every name in doubt is stored here or nothing
 * goes on: a failure stops the attempt while the rows still give them. */
async function recordStorageOutcome(sc: any, userId: string, receipt: NonNullable<Parameters<typeof eraseAccountMediaEvents>[2]>, steps: DeletionStepResult[], deletedCounts: Record<string, number>, targets: FileTargets): Promise<boolean> {
  const marked = readReceiptStamp(receipt.p_worker).caveats.includes('storage-unconfirmed');
  if (!marked && targets.recalled.length === 0 && targets.inDoubt.length === 0) return true;
  return step(steps, 'record_storage_outcome', async () => { await keepUnconfirmedFiles(sc, receipt.p_request, targets); if (marked) deletedCounts.media_events = (deletedCounts.media_events ?? 0) + await eraseAccountMediaEvents(sc, userId, receipt); });
}

/** The claim's reply was lost or malformed. If the claim committed, the request
 * would stay `executing` under a token only this call ever held, with nothing
 * erased and no way to retry. This call has started no work and will start none,
 * so the row carrying its own token can be returned to a retryable state by the
 * existing finish owner. It never proceeds to erase on an unconfirmed claim, and
 * any doubt here leaves the claim held. Recovery stays closed either way: 4040
 * closes it with the claim, and nothing opens it again. */
async function releaseUnstartedClaim(sc: any, userId: string, token: string, opts: ExecuteOptions): Promise<string> {
  const held = CLAIM_UNCONFIRMED;
  try {
    const { data: row, error } = await sc.from('user_deletion_requests').select(CLAIM_EVIDENCE).eq('user_id', userId).eq('execution_token', token).maybeSingle();
    if (error || !row) return held;
    const released = await sc.rpc('finish_account_deletion_attempt', {
      p_request: row.deletion_request_id, p_token: token, p_success: false,
      // Leave the receipt alone when an earlier attempt is uncounted: this call
      // recorded nothing, and an unstamped row already reads as unknown.
      ...(earlierCounts(row) === 'recorded' && {
        p_actor: opts.actorId, p_generation: opts.generation, p_deleted: {}, p_tombstoned: {},
        p_policy: DELETION_POLICY_VERSION, p_worker: receiptStamp(DELETION_WORKER_VERSION, inheritedCaveats(row), { steps: [], warnings: [] }),
      }),
    });
    return !released.error && released.data === true
      ? UNSTARTED_CLAIM_RELEASED : held;
  } catch { return held; }
}

/** Settlement locks the receipt and then the identity. An Auth deletion still
 * cascading holds the identity and then needs the receipt, so settling during it
 * deadlocks, and PostgreSQL cancels the Auth deletion that is never sent again.
 * Asking about the identity first, in its own transaction, waits for that
 * deletion instead. Settlement still decides; this only says "not yet". */
async function identityNotYetRemoved(sc: any, requestId: string): Promise<string | null> {
  const unavailable = 'Deletion outcome unavailable; keep the existing claim';
  const { data: row, error } = await sc.from('user_deletion_requests').select('status, execution_subject_id').eq('deletion_request_id', requestId).maybeSingle();
  if (error) return unavailable;
  if (row?.status !== 'executing' || !row.execution_subject_id) return null;
  const identity = await sc.rpc('lock_recoverable_account_identity', { p_user: row.execution_subject_id });
  if (identity.error || typeof identity.data !== 'boolean') return unavailable;
  return identity.data ? 'auth_deletion_unsettled' : null;
}

/** post_media names its files without asking whose they are. 2083 made such rows
 * from post texts and checked nothing, so a row of theirs can name somebody else's
 * photo. Only a path that carries their own id is removed. */
function collectRowPath(bucket: string, path: string, userId: string, targets: FileTargets): void {
  // A restored file names its media record and no person (4041). It went with that
  // record before this step, if the record was theirs.
  const record = restoredRecordOf(path);
  if (record) { targets.restored.push({ record, bucket, path }); return; }
  const whose = whoseFile(path, userId);
  if (whose === 'other') targets.others += 1;
  else if (whose === 'unclear') targets.unclear.push({ bucket, path });
  else targets.push({ bucket, path });
}

/** What only all the names together can tell. A file of somebody else is kept, and
 * that is all there is to say. A name that looks like theirs and leads nowhere may
 * leave an object behind, and so may one that somebody else has too. Another attempt
 * would find the same, so those names are kept like the name of a refused removal. */
async function finishCollection(sc: any, userId: string, steps: DeletionStepResult[], warnings: string[], targets: FileTargets): Promise<void> {
  const left = await addUnwritten(sc, userId, targets).catch(() => null);
  if (left) for (const file of left) targets.inDoubt.push(file); else targets.unread.push('files under another name');
  if (left?.length !== 0) { steps.push({ step: 'collect_renamed_paths', ok: false, error: left === null ? 'who else names them could not be read' : `${left.length} of them belong to a row of somebody else` }); warnings.push('Storage may have files of theirs under another name than their rows give. Some were kept, because somebody else names them or could not be ruled out — those objects may remain in storage'); }
  if (targets.others > 0) warnings.push(`${targets.others} post media name(s) lead to a file of somebody else. Those files were kept`);
  await reportKeptRestorations(sc, steps, warnings, targets);
  if (targets.unclear.length === 0) return;
  for (const file of targets.unclear) targets.inDoubt.push(file);
  steps.push({ step: 'collect_unclear_paths', ok: false, error: `${targets.unclear.length} stored file name(s) lead to no object` });
  warnings.push(`${targets.unclear.length} stored file name(s) could not be followed — those objects may remain in storage`);
}

/** By now every media record of theirs is gone, and its files with it. One that is
 * still there belongs to another account, and so does the restored file a row of
 * theirs names. It is kept. Its path does not say whose photo it is, so this run
 * cannot vouch that nothing of theirs stayed, and the receipt says so. */
async function reportKeptRestorations(sc: any, steps: DeletionStepResult[], warnings: string[], targets: FileTargets): Promise<void> {
  const kept = new Set<string>(), records = [...new Set(targets.restored.map(({ record }) => record))];
  const known = records.length === 0 || await step(steps, 'check_restored_files', async () => {
    for (let at = 0; at < records.length; at += 100) {
      const { data } = must<{ data?: unknown; error?: any }>(await sc.from('media_assets').select('id').in('id', records.slice(at, at + 100)), 'restored files');
      if (!Array.isArray(data)) throw new Error('restored files: no rows');
      for (const { id } of data) kept.add(id);
    }
  });
  if (!known) targets.unread.push('restored files'); for (const { record, bucket, path } of targets.restored) if (kept.has(record)) targets.inDoubt.push({ bucket, path });
  if (!known) warnings.push('Whose restored files some posts name could not be read — those objects may remain in storage');
  if (kept.size > 0) warnings.push(`${kept.size} restored file(s) named by their posts belong to the media record of another account and were kept — those objects may remain in storage`);
}

/** The same four holds, refused by the database itself (4402, 4403, 4411), and the one question it may find no answer to. */
const HELD_IN_DATABASE: Readonly<Record<string, string>> = { buddy_booking_underway: `${ERASURE_HELD}:buddy_booking`, buddy_dispute_open: `${ERASURE_HELD}:open_dispute`, buddy_payment_open: `${ERASURE_HELD}:buddy_payment`, trail_payment_open: `${ERASURE_HELD}:trail_payment`, trail_payment_needs_operator: `${ERASURE_HELD}:trail_payment_operator`, trail_payment_operator_unknown: ERASURE_HOLD_UNREADABLE };
const heldInDatabase = (error: any): string | null => error?.code === 'P0001' && Object.hasOwn(HELD_IN_DATABASE, error.message) ? HELD_IN_DATABASE[error.message]! : null;
function heldOrReply<T extends { error?: any }>(reply: T): T { const held = heldInDatabase(reply?.error); if (held) throw new Error(held); return reply; }

/** Files an earlier attempt could not confirm removed. Their rows are gone, so only
 * this list still names them. They are tried again by the rule for a name that no row
 * gives: not if a record or a post of somebody else has it now. Such a name stays in
 * the list, so the receipt has to lead there. So does one that was never tried,
 * because it does not say that the file is theirs. */
async function collectUnconfirmedFiles(sc: any, userId: string, requestId: string, steps: DeletionStepResult[], warnings: string[], targets: FileTargets): Promise<void> {
  await pagedCollectStep(steps, warnings, { name: 'collect_unconfirmed_paths', subject: 'earlier unconfirmed', noun: 'paths', files: targets }, async readAll => {
    const named = new Map<string, string[]>(); let found = 0;
    await readAll(() => sc.from('account_deletion_files_unconfirmed').select('bucket, path').eq('deletion_request_id', requestId).order('bucket', { ascending: true }).order('path', { ascending: true }),
      rows => { for (const { bucket, path } of rows) named.set(bucket, [...(named.get(bucket) ?? []), path]); return rows.length; });
    for (const [bucket, paths] of named) {
      const own = paths.filter(path => whoseFile(path, userId) === 'theirs'), { free, kept, taken } = await otherNamesOf(sc, { owner_user_id: userId, storage_bucket: bucket }, own, userId);
      for (const path of [...free, ...kept]) { targets.push({ bucket, path }); targets.recalled.push({ bucket, path }); found += 1; }
      if (own.length < paths.length) warnings.push(`${paths.length - own.length} file name(s) from an earlier attempt do not say whose file it is and stay in the list — those objects may remain in storage`);
      if (taken.length > 0) warnings.push(`${taken.length} file name(s) from an earlier attempt are not tried again, because somebody else names them now — those objects may remain in storage`);
    }
    return found;
  });
}

/** Keeps the name of each file in doubt, and lets go of one that is gone by now. The
 * rows that name them are deleted next. */
async function keepUnconfirmedFiles(sc: any, requestId: string, { inDoubt, recalled }: Pick<FileTargets, 'inDoubt' | 'recalled'>): Promise<void> {
  const same = (a: { bucket: string; path: string }) => (b: { bucket: string; path: string }) => a.bucket === b.bucket && a.path === b.path;
  for (let at = 0; at < inDoubt.length; at += IN_LIST_CHUNK) must(await sc.from('account_deletion_files_unconfirmed')
    .upsert(inDoubt.slice(at, at + IN_LIST_CHUNK).map(({ bucket, path }) => ({ deletion_request_id: requestId, bucket, path })), { onConflict: 'deletion_request_id,bucket,path', ignoreDuplicates: true }), 'keep the names of files in doubt');
  for (const { bucket, path } of recalled.filter(file => !inDoubt.some(same(file)))) must(await sc.from('account_deletion_files_unconfirmed')
    .delete().eq('deletion_request_id', requestId).eq('bucket', bucket).eq('path', path), 'let go of a name that is gone');
}
import { removeObjects } from '../../lib/media/objectRemoval.js';
import { otherNamesOf } from '../../lib/media/purgePaths.js';

/** The rows that name their files go next. After that a file is found only by a name
 * that was kept, so nothing may be left that has none: not every list of files was read
 * to its end, or this run has no receipt to keep a name with. The rows are still there,
 * and another attempt reads them again. */
function assertFilesNamed({ unread, inDoubt }: FileTargets, canKeep: boolean): void {
  if (unread.length > 0) throw new Error(`${FILE_NAMES_UNREAD}:${[...new Set(unread)].join(',')}`);
  if (!canKeep && inDoubt.length > 0) throw new Error(`${inDoubt.length} file(s) may be left, and there is no receipt to keep their names`);
}
import { FILE_NAMES_UNREAD } from './erasureHolds.js';
import { assertNoGeneratedMedia, eraseGeneratedMedia } from './generatedMedia.js';

/** The files that only the folders of this person still show (ownFolders.ts). The names of
 * those that may be left are stored before the identity goes, and only then does the
 * reply say so, because its words put the mark on the receipt. An attempt that stops here
 * needs none: the files are still in their folders, and the next one finds them. */
async function eraseUnnamedFiles(sc: any, userId: string, receipt: NonNullable<Parameters<typeof eraseAccountMediaEvents>[2]>, steps: DeletionStepResult[], warnings: string[], deletedCounts: Record<string, number>): Promise<boolean> {
  let told: string[] = [];
  const ok = await step(steps, 'erase_unnamed_files', async () => {
    const earlier: Array<{ bucket: string; path: string }> = [];
    await createPagedReader().readAll(() => sc.from('account_deletion_files_unconfirmed').select('bucket, path').eq('deletion_request_id', receipt.p_request).order('bucket', { ascending: true }).order('path', { ascending: true }),
      rows => { for (const { bucket, path } of rows) earlier.push({ bucket, path }); return rows.length; });
    const found = await clearOwnFolders(sc, userId, earlier);
    // The database keeps the identity as long as such a record exists, and the one request
    // to remove it would be spent. Reading the folders took time, so this is asked again.
    await assertAccountMediaEmpty(sc, userId).catch(() => { throw new Error(MEDIA_RECORD_MADE); });
    // Only the attempt that still holds the request may change its list of names. The owner of
    // the receipt refuses any other: one that woke up later would leave names nobody looks at.
    if (found.left.length + found.gone.length > 0) deletedCounts.media_events = (deletedCounts.media_events ?? 0) + await eraseAccountMediaEvents(sc, userId, receipt);
    await keepUnconfirmedFiles(sc, receipt.p_request, { inDoubt: found.left, recalled: found.gone });
    told = whatStayed(found);
    return found.removed;
  });
  warnings.push(...(ok ? told : ['The folders with the stored files of this person were not cleared to the end — the sign-in identity was kept; retry is safe']));
  return ok;
}
import { clearOwnFolders, MEDIA_RECORD_MADE, neededFiles, whatStayed } from './ownFolders.js';

/** The removals of LASTING_REMOVALS, each defined once: its step runs it, and so does the second look. */
const lastingRemovals = (sc: any, userId: string) => ({
  delete_messages: () => sc.from("messages").delete().eq("sender_id", userId),
  delete_hidden_gems: () => sc.from("hidden_gems").delete().eq("submitted_by", userId),
  delete_notifications_actor: () => sc.from("notifications").delete().eq("actor_id", userId),
  delete_compass_memories: () => sc.from("compass_memories").delete().eq("user_id", userId),
  erase_intel_contributions: () => sc.rpc("erase_intel_for_actor", { p_actor_id: userId }),
});

/** The second look, just before the identity goes, and once more right before the dispatch. It tries every one
 * of them before it says which are left.
 * The last two are repeated for another reason: with such a row the database refuses to remove the identity,
 * and by then the one dispatch is recorded and is never sent again. */
async function eraseLateRecords(sc: any, userId: string, claim: { request: string; token: string }): Promise<void> {
  const removals: Record<string, () => PromiseLike<{ error?: any }>> = lastingRemovals(sc, userId), left: string[] = [];
  for (const name of Object.keys(LASTING_REMOVALS)) {
    try { must(await removals[name]!(), name); } catch { left.push(name); }
  } // and the rulings again for what an open request can have written since, last, because a message leaves a line in one of them
  try { await carryOutApprovedRulings(sc, userId, claim, 'late'); } catch (error) { left.push(stoppedAt(error)); }
  if (left.length > 0) throw new Error(`${LASTING_RECORDS}:${left.join(",")}`);
  await deleteSourcelessContributions(sc, userId, true);
  await releaseDefaultCollection(sc, userId);
}

async function releaseDefaultCollection(sc: any, userId: string): Promise<void> {
  must(await sc.from("collections").update({ is_default: false }).eq("owner_id", userId).eq("is_default", true), "release default collection");
}
import { askedJustNow, closeAccount } from './accountClosing.js';

/** The row of a draft goes, and the AI provider never confirmed that its copy is gone. The
 * mark is on the receipt before that. The stamp is made of the warning, so the warning goes
 * again if nothing was stored: the row stays then, and the next attempt asks once more. */
async function markUnconfirmedCopy(sc: any, userId: string, receipt: Parameters<typeof eraseAccountMediaEvents>[2], warnings: string[], deletedCounts: Record<string, number>): Promise<void> {
  if (warnings.includes(GENERATED_COPY_LEFT)) return;
  warnings.push(GENERATED_COPY_LEFT);
  if (!receipt) return; // removal of the content alone has none
  try { deletedCounts.media_events = (deletedCounts.media_events ?? 0) + await eraseAccountMediaEvents(sc, userId, receipt); }
  catch (error) { warnings.pop(); throw error; }
}

/** A cover, a photo of a place or the evidence of a report stays, also if a row of the
 * person names the same file: the host of an event is named beside its cover, and a reported
 * photo by its message. It is taken off the list here, and the step that reads the folders
 * counts it for the reply. If nobody can say what is needed, nothing is removed, the rows
 * keep their names, and the next attempt asks again. */
async function setAsideNeeded(sc: any, userId: string, steps: DeletionStepResult[], targets: FileTargets): Promise<void> {
  if (targets.length === 0) return;
  let staying: FileTargets[number][] = [];
  const asked = await step(steps, 'set_aside_needed_files', async () => {
    const needed = await neededFiles(sc, userId, true); staying = targets.filter(file => needed(file)); return staying.length;
  });
  if (!asked) targets.unread.push('who still needs a file');
  const going = asked ? targets.filter(file => !staying.includes(file)) : [];
  targets.length = 0; for (const file of going) targets.push(file);
}
