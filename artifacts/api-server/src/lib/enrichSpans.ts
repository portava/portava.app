import { mentionTokenDigest, missingMentionTokenColumn } from './mentionTokenDigest.js';
import { currentTagDisplayGrant } from './tagDisplayWatch.js';
import { readBlockExclusions, isExcluded, exclusions, type ExclusionSet } from './exclusionSet.js';
/**
 * enrichSpans — batch-fetch persisted @mention tags and #hashtag usages for a
 * list of content items, then compute character-level positions by searching
 * each item's text for the confirmed tokens.
 *
 * Both the `tags` and `hashtag_usage` tables store only which users/slugs
 * appeared in a piece of content — they do NOT persist character positions.
 * This module computes positions dynamically by regex-searching the content
 * text for each confirmed @handle / #slug token, producing positioned spans
 * that the client's RichText component uses for precise inline rendering.
 */

/**
 * Supported @mention entity types emitted by `enrichSpans`.
 *
 * **Current DB scope: `'user'` only.**
 * The `tags` table (migration 0043) stores `tagged_user_id` (UUID) but no
 * equivalent column for event, circle, trip, or place targets.  Until the
 * schema is extended with those FK columns, only `'user'` can be resolved
 * and enriched here.
 *
 * The client-side `RichTextEntityType` deliberately includes the full set
 * (`user | event | circle | trip | place`) so the rendering component and
 * navigation layer are ready.  When future migrations add entity-specific
 * tag rows, change this union and the fetch logic below accordingly.
 */
export type SpanEntityType = 'user';

export interface SpanTag {
  displayGrant?: string;
  type: SpanEntityType;
  /** User UUID — used for profile API calls. */
  id: string;
  /** The handle that appears after @ in the text — used for navigation + TagPreviewSheet. */
  matchToken: string;
  /** Zero-based start character index of the @token in the source text. */
  startChar: number;
  /** Zero-based end character index (exclusive) of the @token. */
  endChar: number;
  /** True when this user blocks or is blocked by the viewer → render as plain text. */
  isBlocked?: boolean;
  /** True when the user's profile no longer exists → render as plain text. */
  isDeleted?: boolean;
  /** UUID of the `tags` table row — provided so the tagged user can self-remove. */
  tagRowId?: string;
}

export interface SpanHashtag {
  /** Canonical slug — the word after # in the text. */
  slug: string;
  hashtagId: string;
  /** Zero-based start character index of the #token in the source text. */
  startChar: number;
  /** Zero-based end character index (exclusive) of the #token. */
  endChar: number;
  /** When true the hashtag is blocked site-wide → client renders as plain text. */
  isBlocked?: boolean;
}

export interface ContentSpans {
  /** Present when the displayed source text had private mention tokens removed. */
  redactedContent?: string;
  tags: SpanTag[];
  hashtagUsages: SpanHashtag[];
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Tags reference the recipient and source. Unmatched, independently typed text stays intact. */
export function redactMentionTokens(content: string, hidden: ReadonlySet<string> | undefined, unresolved: boolean): string {
  return content.replace(/(?<![\w@])@([a-z0-9_]{1,64})(?![\w])/gi, (token, handle: string) =>
    unresolved || hidden?.has(handle.toLowerCase()) ? '[mention]' : token);
}

/** Used when a source can be read but its mention permissions cannot. */
export function withholdUnverifiedMentions<T extends string | null | undefined>(content: T): T | string {
  return typeof content === 'string' ? redactMentionTokens(content, undefined, true) : content;
}

interface RawTag {
  displayGrant?: string;
  type: 'user';
  id: string;
  matchToken: string;
  isBlocked?: boolean;
  isDeleted?: boolean;
  tagRowId?: string;
}

interface RawHashtag {
  slug: string;
  hashtagId: string;
  /** True when the hashtag row has is_blocked=true — client renders as plain text. */
  isBlocked?: boolean;
}

/**
 * Given a content string and raw span whitelists, search for each token in the
 * text and emit one positioned span per occurrence.  Spans not found in the
 * text are omitted; the same token appearing multiple times yields multiple
 * spans (one per occurrence), which is the correct behaviour for position-based
 * rendering.
 */
function computePositions(
  content: string,
  rawTags: RawTag[],
  rawHashtags: RawHashtag[],
): ContentSpans {
  const result: ContentSpans = { tags: [], hashtagUsages: [] };

  for (const tag of rawTags) {
    if (!tag.matchToken) continue;
    const pattern = new RegExp(`(?<![\\w@])@${escapeRegex(tag.matchToken)}(?=[^\\w]|$)`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(content)) !== null) {
      result.tags.push({
        type: 'user',
        id: tag.id,
        ...(tag.displayGrant ? { displayGrant: tag.displayGrant } : {}),
        matchToken: tag.matchToken,
        startChar: m.index,
        endChar: m.index + m[0].length,
        ...(tag.tagRowId   ? { tagRowId:   tag.tagRowId } : {}),
        ...(tag.isBlocked  ? { isBlocked:  true } : {}),
        ...(tag.isDeleted  ? { isDeleted:  true } : {}),
      });
    }
  }

  for (const h of rawHashtags) {
    if (!h.slug) continue;
    const pattern = new RegExp(`#${escapeRegex(h.slug)}(?=[^\\w]|$)`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(content)) !== null) {
      result.hashtagUsages.push({
        slug: h.slug,
        hashtagId: h.hashtagId,
        startChar: m.index,
        endChar: m.index + m[0].length,
        ...(h.isBlocked ? { isBlocked: true } : {}),
      });
    }
  }

  return result;
}

// ── Public API ─────────────────────────────────────────────────────────────────

/**
 * For each `{id, content}` item in `items`:
 *   1. Fetch saved @mention tags from the `tags` table (joined to profiles for handles).
 *   2. Fetch saved #hashtag usages from `hashtag_usage` (joined to `hashtags` for slugs).
 *   3. Optionally check the `blocks` table when `viewerUserId` is provided, marking
 *      blocked users' tags with `isBlocked: true` so the client renders them as plain text.
 *   4. Compute character positions by regex-searching each item's content for the
 *      confirmed tokens, producing positioned SpanTag / SpanHashtag objects.
 *
 * Returns a `Record<sourceId, ContentSpans>`.  Every input id is guaranteed to
 * have an entry (empty arrays when no spans exist), so callers can safely spread.
 *
 * @param sc           Service-role Supabase client (bypasses RLS for internal joins)
 * @param sourceType   e.g. 'post' | 'comment' | 'message'
 * @param items        Array of `{ id: string; content: string }` — the items to enrich
 * @param viewerUserId Optional viewer's user id; when provided blocks are checked
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function enrichSpans(
  sc: any,
  sourceType: string,
  items: Array<{ id: string; content: string }>,
  viewerUserId?: string,
): Promise<Record<string, ContentSpans>> {
  const result: Record<string, ContentSpans> = {};
  const contentMap: Record<string, string> = {};
  for (const item of items) {
    result[item.id]     = { tags: [], hashtagUsages: [] };
    contentMap[item.id] = item.content;
  }

  const sourceIds = items.map((i) => i.id);
  if (sourceIds.length === 0) return result;

  // ── User-mention tags ──────────────────────────────────────────────────────
  const displayGrant = items.some(item => item.content?.includes('@')) ? await currentTagDisplayGrant(sc, viewerUserId) : null;
  const tagRows = await readSourceTags(sc, sourceType, sourceIds);

  const taggedUserIds: string[] = [
    ...new Set(((tagRows ?? []) as any[]).map((r: any) => r.tagged_user_id as string)),
  ];
  const profileMap = new Map<string, {handle: string; visible: boolean; renamedAt: string | null}>();
  if (taggedUserIds.length > 0) {
    const { data: profiles, error } = await sc.from('profiles')
      .select('id, handle, tag_permission, username_updated_at').in('id', taggedUserIds);
    if (!error) for (const p of profiles ?? []) {
      if (p.handle) profileMap.set(p.id, {
        handle: p.handle,
        renamedAt: p.username_updated_at ?? null,
        visible: ['anyone', 'interacted', 'friends_only', 'approval_required'].includes(p.tag_permission),
      });
    }
  }

  // Optional block check.
  //
  // FAIL-CLOSED, shape 2 (lib/exclusionSet.ts): this set decorates ONE part of
  // the enrichment — whether a @mention renders as a link or as plain text.
  // Everything else this function returns (hashtags, place spans, the text
  // itself) is not block-scoped, and enrichSpans has no way to refuse: it is
  // called from inside a dozen feed builders that would each have to grow an
  // error path. So an unreadable `blocks` table marks EVERY tagged user as
  // blocked — every mention degrades to plain text, the content still renders,
  // and no blocked user's handle becomes a live link to their profile.
  //
  // Previously `(blockRows ?? [])` made a resolved DB error an empty set, and
  // every mention linked through as if no block existed.
  let blockedSet: ExclusionSet = exclusions([]);
  if (viewerUserId && taggedUserIds.length > 0) {
    blockedSet = await readBlockExclusions(sc, viewerUserId, { among: taggedUserIds });
  }

  // Build per-source raw tag whitelists
  const rawTagsMap: Record<string, RawTag[]> = {};
  for (const id of sourceIds) rawTagsMap[id] = [];
  const privateHandles = new Map<string, Set<string>>();
  const unresolvedSources = new Set<string>();
  const tokensBySource = new Map<string, Set<string>>();
  for (const [id, content] of Object.entries(contentMap)) {
    const tokens = (content ?? '').matchAll(/(?<![\w@])@([a-z0-9_]{1,64})(?![\w])/gi);
    tokensBySource.set(id, new Set(Array.from(tokens, match => match[1]!.toLowerCase())));
  }

  for (const row of (tagRows ?? []) as any[]) {
    const uid    = row.tagged_user_id as string;
    const profile = profileMap.get(uid);
    if (!rawTagsMap[row.source_id]) continue;
    if (!profile) {
      unresolvedSources.add(row.source_id);
      continue;
    }
    const { handle } = profile;
    const tokens = tokensBySource.get(row.source_id)!;
    const current = handle.toLowerCase();
    const hidden = !profile.visible || row.suppressed !== false || row.status !== 'approved';
    let spelling: string | undefined;
    if (row.mention_token_digest) {
      spelling = [...tokens].find(token => mentionTokenDigest(sourceType, row.source_id, uid, token) === row.mention_token_digest);
      // The known original was edited out. Independently typed tokens do not
      // belong to this recipient, even if this tag is currently private.
      if (!spelling) continue;
    } else {
      // Legacy and ID-only rows do not identify an original token. Even the
      // apparent owner of a token can have acquired that spelling later.
      const renamed = profile.renamedAt && !(Date.parse(profile.renamedAt) < Date.parse(row.created_at));
      if (hidden || renamed || !tokens.has(current)) {
        unresolvedSources.add(row.source_id);
        continue;
      }
      spelling = current;
    }

    if (hidden || spelling !== current) {
      // A retired spelling must never lead to whoever subsequently claims it.
      const withheld = privateHandles.get(row.source_id) ?? new Set<string>();
      withheld.add(spelling);
      privateHandles.set(row.source_id, withheld);
      continue;
    }
    rawTagsMap[row.source_id].push({
      type: 'user',
      id: uid,
      matchToken: handle,
      tagRowId: row.id as string,
      ...(displayGrant && !isExcluded(blockedSet, uid) ? { displayGrant } : {}),
      ...(isExcluded(blockedSet, uid) ? { isBlocked:  true } : {}),
    });
  }

  // ── Hashtag usages ─────────────────────────────────────────────────────────
  const { data: usageRows } = await sc
    .from('hashtag_usage')
    .select('source_id, hashtag_id')
    .eq('source_type', sourceType)
    .in('source_id', sourceIds);

  const hashtagIds: string[] = [
    ...new Set(((usageRows ?? []) as any[]).map((r: any) => r.hashtag_id as string)),
  ];

  // hashtagId → { slug, isBlocked }
  const hashtagMetaMap: Record<string, { slug: string; isBlocked: boolean }> = {};
  if (hashtagIds.length > 0) {
    const { data: hashtags } = await sc
      .from('hashtags')
      .select('id, slug, is_blocked')
      .in('id', hashtagIds);
    for (const h of (hashtags ?? []) as any[]) {
      if (h.slug) hashtagMetaMap[h.id] = { slug: h.slug, isBlocked: !!h.is_blocked };
    }
  }

  const rawHashtagsMap: Record<string, RawHashtag[]> = {};
  for (const id of sourceIds) rawHashtagsMap[id] = [];

  for (const row of (usageRows ?? []) as any[]) {
    const meta = hashtagMetaMap[row.hashtag_id];
    if (meta && rawHashtagsMap[row.source_id]) {
      rawHashtagsMap[row.source_id].push({
        slug: meta.slug,
        hashtagId: row.hashtag_id,
        ...(meta.isBlocked ? { isBlocked: true } : {}),
      });
    }
  }

  // ── Compute positions for each item ────────────────────────────────────────
  for (const id of sourceIds) {
    const content = contentMap[id] ?? '';
    const hidden = privateHandles.get(id);
    const unresolved = tagRows === null || unresolvedSources.has(id);
    const displayed = hidden || unresolved ? redactMentionTokens(content, hidden, unresolved) : content;
    result[id] = computePositions(
      displayed,
      rawTagsMap[id]     ?? [],
      rawHashtagsMap[id] ?? [],
    );
    if (displayed !== content) result[id].redactedContent = displayed;
  }

  return result;
}


/** PostgREST can cap a successful read. A truncated tag list cannot establish
 * which remaining tokens are independently typed text. */
async function readSourceTags(sc: any, sourceType: string, sourceIds: string[]): Promise<any[] | null> {
  const legacyColumns = 'id, source_id, tagged_user_id, suppressed, status, created_at';
  let columns = legacyColumns + ', mention_token_digest';
  const query = () => sc.from('tags').select(columns, { count: 'exact' })
    .eq('source_type', sourceType).in('source_id', sourceIds);
  let first = await query();
  if (missingMentionTokenColumn(first.error)) {
    columns = legacyColumns;
    first = await query();
  }
  if (first.error || !Array.isArray(first.data)) return null;
  if (first.count == null || first.count === first.data.length) return first.data;
  const rows: any[] = [];
  let after: string | undefined;
  while (rows.length < first.count) {
    const page = query().order('id', { ascending: true }).limit(250);
    const { data, error } = await (after ? page.gt('id', after) : page);
    const last = data?.at(-1)?.id;
    if (error || !Array.isArray(data) || typeof last !== 'string' || (after && last <= after)) return null;
    rows.push(...data);
    after = last;
  }
  return rows;
}


/** A message or quote can be returned immediately after a successful send.
 * Keep the committed send usable if an auxiliary permission read fails. */
export async function projectSentMessageMentions(
  sc: Parameters<typeof enrichSpans>[0], viewer: string, id: string, body: string | null,
): Promise<ContentSpans | undefined> {
  if (!body?.includes('@')) return undefined;
  try {
    return (await enrichSpans(sc, 'message', [{ id, content: body }], viewer))[id];
  } catch {
    return { redactedContent: withholdUnverifiedMentions(body), tags: [], hashtagUsages: [] };
  }
}
