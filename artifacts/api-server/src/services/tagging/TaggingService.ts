/**
 * TaggingService
 *
 * Extraction and persistence of @user mentions and #hashtag references.
 *
 * Enforcement (all checked at write time before any insert):
 *  - tag_permission: nobody → skip; friends_only → mutual-follow check;
 *    interacted → any prior interaction check; anyone → always allowed
 *  - Block-list: if tagger blocks or is blocked by tagged user → skip
 *  - Per-item cap: max MAX_MENTIONS unique @mentions per content item
 *  - Per-hour cap: max MAX_TAGS_PER_HOUR author @tags in rolling 1-hour window
 *
 * Returns the list of user IDs successfully tagged (for notification callers).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Logger } from 'pino';
import { normalizedFriendshipPair } from '../../lib/friendDecisions.js';
import {
  MAX_MENTIONS,
  MAX_HASHTAGS,
  MAX_TAGS_PER_HOUR,
  checkHourlyTagLimit,
} from './tagPolicy.js';
import { readBlockExclusions, isExcluded } from '../../lib/exclusionSet.js'; import { withoutBlockedSeats } from '../../lib/circleSeat.js'; import { retainedAccessOf } from '../../lib/tripRetainedRecordGuard.js';

// ─── Regex ────────────────────────────────────────────────────────────────────

const MENTION_RE = /@([A-Za-z0-9_]{1,64})(?![A-Za-z0-9_])/g;
const HASHTAG_RE = /#([A-Za-z0-9]{2,64})/g;

export function extractMentionHandles(content: string): string[] {
  const found: string[] = [];
  let m: RegExpExecArray | null;
  MENTION_RE.lastIndex = 0;
  while ((m = MENTION_RE.exec(content)) !== null) {
    found.push(m[1].toLowerCase());
  }
  return [...new Set(found)];
}

export function extractHashtagSlugs(content: string): string[] {
  const found: string[] = [];
  let m: RegExpExecArray | null;
  HASHTAG_RE.lastIndex = 0;
  while ((m = HASHTAG_RE.exec(content)) !== null) {
    found.push(m[1].toLowerCase());
  }
  return [...new Set(found)];
}

// ─── Constants ────────────────────────────────────────────────────────────────
//
// Defined in tagPolicy so POST /api/tags enforces the same numbers. They used to
// be local to this file, which is precisely why the route enforced neither: a
// second caller could not reach them and no reader of the route could see they
// existed.

// ─── Context ──────────────────────────────────────────────────────────────────

export interface TaggingContext {
  db: SupabaseClient;
  authorId: string;
  sourceType: 'post' | 'comment' | 'message';
  sourceId: string;
  content: string;
  city?: string | null;
  country?: string | null;
  logger?: Logger; /** A retry of an interrupted write: users this source already tags are returned too, so the caller can finish telling them. */ resume?: boolean;
}

/**
 * Processes @mentions and #hashtags. Returns tagged user IDs for notifications.
 * All enforcement (permissions, block-list, rate-limit) is applied before any insert.
 */
export async function processTagging(ctx: TaggingContext): Promise<string[]> {
  const { db, authorId, sourceType, sourceId, content, city, country, logger } = ctx;
  const taggedUserIds: string[] = [];

  try {
    const mentionHandles = extractMentionHandles(content);
    const hashtagSlugs   = extractHashtagSlugs(content);

    const [tagIds] = await Promise.all([
      mentionHandles.length > 0
        ? processMentions(db, authorId, sourceType, sourceId, mentionHandles, logger, ctx.resume === true)
        : Promise.resolve<string[]>([]),
      hashtagSlugs.length > 0 && await everybodyReads(db, authorId, sourceType, sourceId, logger)
        ? processHashtags(db, authorId, sourceType, sourceId, hashtagSlugs, city ?? null, country ?? null, logger)
        : Promise.resolve(),
    ]);

    // Content-visibility filter: suppress notifications for tagged users who
    // cannot access the source content (post/comment visibility; message is
    // already gated by thread membership inside processMentions).
    const visibleIds = await filterByContentVisibility(db, authorId, sourceType, sourceId, tagIds, logger);
    taggedUserIds.push(...visibleIds);
  } catch (err) {
    logger?.error({ err }, 'processTagging outer error');
  }

  return taggedUserIds;
}

/**
 * Returns the subset of taggedIds whose users can actually see the source content.
 * For messages this is always a pass-through (gated earlier by thread membership).
 * For posts: filter out users who cannot see the post visibility level.
 * For comments: resolve the parent post, then apply the same post visibility check.
 */
async function filterByContentVisibility(
  db: SupabaseClient,
  authorId: string,
  sourceType: 'post' | 'comment' | 'message',
  sourceId: string,
  taggedIds: string[],
  logger?: Logger,
): Promise<string[]> {
  if (taggedIds.length === 0 || sourceType === 'message') return taggedIds;

  try {
    let postId = sourceId;

    if (sourceType === 'comment') {
      // Resolve comment → parent post
      const { data: comment } = await db
        .from('posts_comments')
        .select('post_id')
        .eq('id', sourceId)
        .maybeSingle();
      if (!comment) return []; // Comment not found — suppress all
      postId = (comment as any).post_id; const open = await Promise.all(taggedIds.map((id) => decidePostLikersAccess(db, id, postId))); return taggedIds.filter((_, i) => typeof open[i] === 'boolean'); // who may open the post they are named under: the choice, blocks and account of its author count, not those of whoever wrote the comment
    }

    const { data: post } = await db
      .from('posts')
      .select('visibility, author_id, trip_id')
      .eq('id', postId)
      .maybeSingle();

    // FAIL CLOSED. This previously returned the full taggedIds list "because we
    // can't determine visibility" — but an undetermined visibility is not a
    // permission, and the catch at the bottom of this function already treats
    // the same uncertainty as a reason to suppress. Two opposite defaults for
    // one question is the defect; this is the half that was wrong.
    if (!post) return [];

    const visibility = (post as any).visibility ?? 'public';

    if (visibility === 'public') return taggedIds; // All can see it

    if (visibility === 'private') return []; // Only author can see — no notifications

    if (visibility === 'trip_only') {
      // Only the trip's current people can see it: a restored record of an ended trip is told nothing
      const tripId = (post as any).trip_id ?? null;
      if (!tripId) return []; // No trip association — suppress
      const { data: memberRows } = await db
        .from('trip_members')
        .select('user_id, permissions')
        .eq('trip_id', tripId).eq('status', 'accepted').neq('role', 'invited')
        .in('user_id', taggedIds);
      const memberSet = new Set((memberRows ?? []).filter((r) => retainedAccessOf(r) !== 'retained_record_only').map((r: any) => r.user_id as string));
      return taggedIds.filter(id => memberSet.has(id));
    }

    // FRIENDS-ONLY IS NOT FOLLOWERS-ONLY. Both used to fall through to a single
    // one-way follow check, so a stranger who merely followed the author was
    // notified about a friends-only post. The friendship predicate is not
    // redefined here: it is a row in user_friendships keyed by the normalized
    // pair, and normalizedFriendshipPair() from lib/friendDecisions.ts is the
    // existing implementation of that key — reused on BOTH sides of the
    // comparison below. Writing a second definition is how the tagging caps
    // drifted apart from each other in the first place.
    if (visibility === 'friends' || visibility === 'friends_only') {
      const { data: friendRows } = await db
        .from('user_friendships')
        .select('user_a, user_b')
        .or(`user_a.eq.${authorId},user_b.eq.${authorId}`);
      const livePairs = new Set(
        ((friendRows ?? []) as any[]).map((r: any) =>
          normalizedFriendshipPair(r.user_a as string, r.user_b as string).join('|'),
        ),
      );
      return taggedIds.filter((id) =>
        livePairs.has(normalizedFriendshipPair(authorId, id).join('|')),
      );
    }

    if (visibility === 'followers' || visibility === 'followers_only') {
      const { data: followers } = await db
        .from('user_follows')
        .select('follower_id')
        .eq('following_id', authorId)
        .in('follower_id', taggedIds);
      const followerSet = new Set((followers ?? []).map((r: any) => r.follower_id as string));
      return taggedIds.filter(id => followerSet.has(id));
    }

    // Any OTHER visibility value is one this function does not understand, and
    // an unrecognised visibility is not a permission — same rule as the missing
    // post above. Fail closed rather than guessing which relationship gates it.
    logger?.warn({ visibility, postId }, 'filterByContentVisibility: unrecognised visibility — suppressing');
    return [];
  } catch (err) {
    logger?.warn({ err }, 'filterByContentVisibility failed — suppressing all notifications');
    return []; // Safe default on error
  }
}

// ─── Mentions ─────────────────────────────────────────────────────────────────

async function processMentions(
  db: SupabaseClient,
  authorId: string,
  sourceType: 'post' | 'comment' | 'message',
  sourceId: string,
  handles: string[],
  logger?: Logger, resume = false,
): Promise<string[]> {
  const capped = handles.slice(0, MAX_MENTIONS);

  // For message sourceType: restrict tagging to thread members only
  // (prevents notifying users who cannot see the message)
  let allowedUserIds: Set<string> | null = null;
  if (sourceType === 'message') {
    try {
      const { data: msgRow } = await db
        .from('messages')
        .select('thread_id')
        .eq('id', sourceId)
        .maybeSingle();
      if (msgRow) {
        const { data: memberRows } = await withoutBlockedSeats(db, { threadId: (msgRow as any).thread_id }, db
          .from('message_thread_members')
          .select('user_id')
          .eq('thread_id', (msgRow as any).thread_id));
        allowedUserIds = new Set((memberRows ?? []).map((r: any) => r.user_id as string));
      }
    } catch {
      // If lookup fails, be safe and allow no tags for this message
      allowedUserIds = new Set();
    }
  }

  // Per-hour rate-limit check: count author's tags in rolling 1-hour window.
  // Live schema has no `tagged_at` column (0044's tagged_at columns/indexes were
  // never applied — see docs/migrations.md); use `created_at`, which does exist.
  const hourly = await checkHourlyTagLimit(db, authorId, logger);
  if (!hourly.ok) {
    // Fail closed on both branches: an uncountable budget is not an unlimited
    // one, and an exhausted one is not a licence to write.
    if (hourly.code === 'exceeded') {
      logger?.warn({ authorId }, 'processMentions: hourly rate limit exceeded');
    }
    return [];
  }
  const hourCount = hourly.used;

  const { data: profiles, error: pErr } = await db
    .from('profiles')
    .select('id, handle, tag_permission')
    .in('handle', capped);

  if (pErr || !profiles) {
    logger?.error({ err: pErr }, 'processMentions: profile lookup failed');
    return [];
  }

  // Fetch block-list for the author (both directions) once.
  //
  // FAIL-CLOSED, shape 2 (lib/exclusionSet.ts): this decides which of the
  // mentioned handles actually get a tag row WRITTEN. `isExcluded` reports every
  // candidate as excluded when the set is unreadable, so the loop below tags
  // nobody and processMentions returns [] — the same answer it already gives
  // when the hourly budget cannot be counted or the profile lookup fails ("an
  // uncountable budget is not an unlimited one"). Writing no tags is recoverable
  // by re-editing; notifying someone the author blocked is not.
  //
  // `(blockRows ?? [])` previously made a resolved DB error an empty block set,
  // so a blocked user was tagged and notified.
  const blockedSet = await readBlockExclusions(db, authorId);
  if (!blockedSet.ok) {
    logger?.error({ authorId, reason: blockedSet.reason }, 'processMentions: block list unreadable — tagging nobody');
  }

  // Prefetch follows for interacted/friends_only checks
  const profileIds = (profiles as any[]).map((p: any) => p.id);
  let mutualFollowSet = new Set<string>();    // IDs that mutually follow author
  let followsAuthorSet = new Set<string>();   // IDs that follow author
  let authorFollowsSet = new Set<string>();   // IDs that the author follows

  if (profileIds.length > 0) {
    // Who does the author follow?
    const { data: authorFollows } = await db
      .from('user_follows')
      .select('following_id')
      .eq('follower_id', authorId)
      .in('following_id', profileIds);
    authorFollowsSet = new Set<string>((authorFollows ?? []).map((r: any) => r.following_id));

    // Who follows the author (among the tagged profiles)?
    const { data: followsAuthor } = await db
      .from('user_follows')
      .select('follower_id')
      .eq('following_id', authorId)
      .in('follower_id', profileIds);
    for (const r of (followsAuthor ?? []) as any[]) followsAuthorSet.add(r.follower_id);

    // Mutual = both sides
    for (const id of authorFollowsSet) {
      if (followsAuthorSet.has(id)) mutualFollowSet.add(id);
    }
  }

  const taggedIds: string[] = [];
  const remainingSlots = MAX_TAGS_PER_HOUR - (hourCount ?? 0);

  for (const profile of (profiles as any[]).slice(0, remainingSlots)) {
    if (profile.id === authorId) continue;
    if (isExcluded(blockedSet, profile.id)) continue;
    // For messages: only tag users who are thread members (content-visibility guard)
    if (allowedUserIds !== null && !allowedUserIds.has(profile.id)) continue;

    const perm: string = profile.tag_permission ?? 'anyone';
    if (perm === 'nobody') continue;

    if (perm === 'friends_only' && !mutualFollowSet.has(profile.id)) continue;

    if (perm === 'interacted') {
      // Accept if either follow direction exists (mutual, author→target, target→author)
      const hasInteracted =
        mutualFollowSet.has(profile.id) ||
        followsAuthorSet.has(profile.id) ||
        authorFollowsSet.has(profile.id);
      if (!hasInteracted) {
        // Also check if there's a message thread (quick heuristic)
        const { data: threadCheck } = await db
          .from('message_thread_members')
          .select('thread_id')
          .eq('user_id', authorId)
          .limit(1);
        const authorThreadIds = (threadCheck ?? []).map((r: any) => r.thread_id);
        if (authorThreadIds.length > 0) {
          const { data: sharedThread } = await db
            .from('message_thread_members')
            .select('thread_id')
            .eq('user_id', profile.id)
            .in('thread_id', authorThreadIds)
            .maybeSingle();
          if (!sharedThread) continue;
        } else {
          continue;
        }
      }
    }

    // Dedup guard: if this (source, tagged_user) pair already exists,
    // skip — callers should not dispatch a second notification for re-processing.
    const { data: existing, error: dedupErr } = await db
      .from('tags')
      .select(resume ? 'id, suppressed' : 'id')
      .eq('source_type', sourceType)
      .eq('source_id', sourceId)
      .eq('tagged_user_id', profile.id)
      .maybeSingle();

    // An unsuccessful lookup cannot establish a new mention. The unique
    // index still decides which concurrent writer may return a recipient.
    if (dedupErr) {
      logger?.warn({ err: dedupErr, handle: profile.handle }, 'tag dedup lookup failed — skipping mention');
      continue;
    }

    if (existing && resume && (existing as any).suppressed !== true) taggedIds.push(profile.id); if (existing) continue; // Already tagged — at-most-once notification guaranteed (on resume the caller checks the ledger; a removed tag stays removed)

    // approval_required: write status='pending', matching POST /api/tags.
    //
    // This path used to omit `status` entirely and take 0064's DEFAULT
    // 'approved', so the same user with the same setting got a pending tag from
    // the REST route and an auto-approved one from an inline @mention. The
    // route's behaviour is the correct one: 0064 exists specifically to support
    // approval_required, and interactionPermissions implements it — silently
    // approving here defeated a privacy setting the rest of the system honours.
    const status = perm === 'approval_required' ? 'pending' : 'approved';

    const { error: insErr } = await db
      .from('tags')
      .insert({ source_type: sourceType, source_id: sourceId, tagger_id: authorId, tagged_user_id: profile.id, status });

    // Two callers may both observe an empty lookup. An ignored upsert
    // reports success to both. A plain insert lets tags_dedup_idx report
    // the losing write, so only the writer that created the row notifies.
    if (insErr) {
      if (insErr.code !== '23505') logger?.warn({ code: insErr.code }, 'tags insert failed');
      continue;
    }

    taggedIds.push(profile.id);
  }

  return taggedIds;
}

// ─── Hashtags ─────────────────────────────────────────────────────────────────

async function processHashtags(
  db: SupabaseClient,
  authorId: string,
  sourceType: 'post' | 'comment' | 'message',
  sourceId: string,
  slugs: string[],
  city: string | null,
  country: string | null,
  logger?: Logger,
): Promise<void> {
  const capped = slugs.slice(0, MAX_HASHTAGS);

  for (const slug of capped) {
    try {
      const { data: ht, error: htErr } = await db
        .from('hashtags')
        .upsert(
          { slug, name: slug, updated_at: new Date().toISOString() },
          { onConflict: 'slug' },
        )
        .select('id, is_blocked')
        .single();

      if (htErr || !ht) {
        logger?.warn({ err: htErr, slug }, 'hashtag upsert failed');
        continue;
      }

      const htRow = ht as any;
      if (htRow.is_blocked) continue;

      // Atomically insert usage row + increment usage_count in one DB-side operation.
      // upsert_hashtag_usage_and_increment uses ON CONFLICT DO NOTHING so concurrent
      // writes for the same (hashtag_id, source_type, source_id) never double-count.
      const { error: rpcErr } = await db.rpc('upsert_hashtag_usage_and_increment', {
        p_hashtag_id:  htRow.id,
        p_source_type: sourceType,
        p_source_id:   sourceId,
        p_author_id:   authorId,
        p_city:        city ?? null,
        p_country:     country ?? null,
      });

      if (rpcErr) {
        logger?.warn({ err: rpcErr, slug }, 'upsert_hashtag_usage_and_increment failed');
        continue;
      }
    } catch (err) {
      logger?.warn({ err, slug }, 'processHashtags item error');
    }
  }
}

/**
 * A hashtag, its use and its town are told to everybody: they are counted, suggested while typing and shown in
 * "trending near". So only words that everybody may read are recorded: those of a published post for everybody whose
 * author has an open account, and of a comment on such a post. Never those of a message. A post or an author that
 * cannot be read is not known to be open, so nothing is recorded.
 */
async function everybodyReads(db: SupabaseClient, authorId: string, sourceType: TaggingContext['sourceType'], sourceId: string, logger?: Logger): Promise<boolean> {
  if (sourceType === 'message') return false;
  try {
    let postId: string | null = sourceId;
    if (sourceType === 'comment') {
      const { data, error } = await db.from('posts_comments').select('post_id').eq('id', sourceId).maybeSingle();
      if (error) throw error;
      postId = (data as { post_id?: string } | null)?.post_id ?? null;
    }
    if (!postId) return false;
    const { data, error } = await db.from('posts').select('author_id, visibility, status, post_status').eq('id', postId).maybeSingle();
    if (error) throw error;
    const post = data as { author_id: string; visibility?: string | null; status?: string | null; post_status?: string | null } | null;
    if (!post || (post.visibility ?? 'public') !== 'public' || (post.status ?? 'active') !== 'active' || !isPostPublished(post)) return false;
    const people = [...new Set([post.author_id, authorId])].map((author_id) => ({ author_id }));
    return (await filterCurrentPostAuthors(db, ANYBODY, people, { throwOnUnavailable: true })).length === people.length;
  } catch (err) {
    logger?.warn({ err, sourceType, sourceId }, 'hashtags not recorded: who may read the words is not known');
    return false;
  }
}
import { ANYBODY, filterCurrentPostAuthors } from '../../lib/postAuthorAudience.js'; import { isPostPublished } from '../../lib/postVisibility.js'; import { decidePostLikersAccess } from '../../lib/postLikersGate.js';
