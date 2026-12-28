/**
 * richTextSegments.ts — pure segment-building logic for RichText.
 *
 * No React, no Expo, no native modules — safe to import in node:test.
 * RichText.tsx imports from here; tests import from here too, so there
 * is a single canonical source of truth for the parsing logic.
 */

// ── Public types (mirrors models.ts Post.tags / Post.hashtagUsages shapes) ────

export type RichTextEntityType = 'user' | 'event' | 'circle' | 'trip' | 'place';

/** A persisted @mention annotation returned by the API (from the `tags` table). */
export interface RichTextTag {
  type: RichTextEntityType;
  id: string;
  /**
   * The token that appears after `@` in the text, e.g. `"alice"` for `@alice`.
   * For `user` type this equals the handle; used for navigation and TagPreviewSheet.
   */
  matchToken: string;
  startChar: number;
  endChar: number;
  isBlocked?: boolean;
  isDeleted?: boolean;
  isPrivate?: boolean;
  tagRowId?: string;
}

/** A persisted #hashtag annotation returned by the API (from `hashtag_usage`). */
export interface RichTextHashtag {
  slug: string;
  startChar: number;
  endChar: number;
  isBlocked?: boolean;
}

// ── Segment types ─────────────────────────────────────────────────────────────

export type PlainSegment   = { kind: 'plain';   text: string };
export type MentionSegment = { kind: 'mention'; tag: RichTextTag;         displayText: string; interactive: boolean };
export type HashtagSegment = { kind: 'hashtag'; hashtag: RichTextHashtag; displayText: string; interactive: boolean };
export type Segment = PlainSegment | MentionSegment | HashtagSegment;
export type WebLinkSegment = { kind: 'webLink'; text: string; url: string };

/**
 * Find explicit web URLs only inside otherwise plain text. Callers opt in;
 * saved mention/hashtag spans retain their own positions and permissions.
 * This is presentation parsing, not URL approval: the opener validates on tap.
 */
export function withWebLinks(segments: Segment[]): (Segment | WebLinkSegment)[] {
  return segments.flatMap((segment): (Segment | WebLinkSegment)[] => {
    if (segment.kind !== 'plain') return [segment];
    const text = segment.text;
    const result: (PlainSegment | WebLinkSegment)[] = [];
    const pattern = /https?:\/\/[^\s<>"'`\u0000-\u001f\u007f]+/gi;
    let cursor = 0;
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      // A URL embedded in another scheme or word remains ordinary text.
      if (start > 0 && !/[\s([{<"'“‘]/.test(text[start - 1])) continue;
      const candidate = match[0];
      const balance: Record<string, number> = { ')': 0, ']': 0, '}': 0 };
      for (const char of candidate) {
        if (char === '(') balance[')']++;
        else if (char === '[') balance[']']++;
        else if (char === '{') balance['}']++;
        else if (char in balance) balance[char]--;
      }
      let end = candidate.length;
      while (end > 0) {
        const last = candidate[end - 1];
        if (/[.,!?;:…’”»]/.test(last)) { end--; continue; }
        if (last in balance && balance[last] < 0) { balance[last]++; end--; continue; }
        break;
      }
      const url = candidate.slice(0, end);
      if (!/^https?:\/\/.+/i.test(url)) continue;
      if (start > cursor) result.push({ kind: 'plain', text: text.slice(cursor, start) });
      result.push({ kind: 'webLink', text: url, url });
      cursor = start + url.length;
    }
    if (cursor < text.length) result.push({ kind: 'plain', text: text.slice(cursor) });
    return result.length ? result : [segment];
  });
}

// ── Segment builder ───────────────────────────────────────────────────────────

/**
 * Split `content` into plain, mention, and hashtag segments using server-side
 * position annotations. Overlapping or out-of-bounds spans are skipped.
 */
export function buildSegments(
  content: string,
  tags: RichTextTag[],
  hashtagUsages: RichTextHashtag[],
): Segment[] {
  type SpanEntry =
    | { start: number; end: number; tag: RichTextTag }
    | { start: number; end: number; hashtag: RichTextHashtag };

  const spans: SpanEntry[] = [
    ...tags.map((t) => ({ start: t.startChar, end: t.endChar, tag: t })),
    ...hashtagUsages.map((h) => ({ start: h.startChar, end: h.endChar, hashtag: h })),
  ];

  spans.sort((a, b) => a.start - b.start);

  const segs: Segment[] = [];
  let cursor = 0;

  for (const span of spans) {
    if (span.start < cursor || span.end > content.length || span.start >= span.end) continue;
    if (span.start > cursor) {
      segs.push({ kind: 'plain', text: content.slice(cursor, span.start) });
    }
    const displayText = content.slice(span.start, span.end);
    if ('tag' in span) {
      const { tag } = span;
      const interactive = !(tag.isBlocked || tag.isDeleted || tag.isPrivate);
      segs.push({ kind: 'mention', tag, displayText, interactive });
    } else {
      const { hashtag } = span;
      segs.push({ kind: 'hashtag', hashtag, displayText, interactive: !hashtag.isBlocked });
    }
    cursor = span.end;
  }

  if (cursor < content.length) {
    segs.push({ kind: 'plain', text: content.slice(cursor) });
  }

  return segs;
}

// ── Navigation route helpers (pure, no router) ────────────────────────────────

/**
 * Returns the in-app route string for a @mention short-press, or `null` when
 * no parameterised route exists for the entity type (e.g. 'circle').
 */
export function mentionNavigationRoute(tag: RichTextTag): string | null {
  switch (tag.type) {
    case 'user':   return `/u/${tag.matchToken}`;
    case 'trip':   return `/trip/${tag.id}`;
    case 'place':  return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(tag.id) ? `/place/${tag.id}?mention=1` : null;
    case 'event':  return /^[a-zA-Z0-9_-]+$/.test(tag.id) ? `/event/${tag.id}` : null;
    default:       return null;
  }
}

/** Returns the in-app route string for a #hashtag short-press. */
export function hashtagNavigationRoute(slug: string): string {
  return `/hashtag/${slug}`;
}
