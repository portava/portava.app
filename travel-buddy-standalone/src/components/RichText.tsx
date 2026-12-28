/**
 * RichText — renders user-generated text with tappable @mention and #hashtag spans.
 *
 * Data model (position-based):
 *   - `tags`          — saved @mention annotations from the `tags` table.
 *                       Each entry carries `startChar`/`endChar` (computed server-side
 *                       by searching the content for the confirmed @handle token).
 *   - `hashtagUsages` — saved #hashtag annotations from the `hashtag_usage` table.
 *                       Each entry carries `startChar`/`endChar` similarly computed.
 *
 * Rendering pipeline:
 *   1. All spans (tags + hashtags) are sorted by `startChar`.
 *   2. The text is sliced into plain and interactive segments using the positions.
 *   3. Overlapping or out-of-bounds spans are skipped gracefully.
 *   4. Blocked/deleted/private tags render as plain text (no link, no press).
 *
 * Fallback behaviour:
 *   When BOTH `tags` and `hashtagUsages` are absent (or empty arrays), the content
 *   renders as plain `<Text>` unless a caller explicitly opts into web links.
 *
 * Short-press → navigate; long-press → TagPreviewSheet mini-card.
 * Navigation routes:
 *   user   → /u/:matchToken  (by handle)
 *   trip   → /trip/:id
 *   place  → /place/:id?mention=1
 *   event  → /event/:id  (the picker reads events, not meetups)
 *   circle → long-press preview only (circles are per-user singletons, no /circle/:id route)
 *
 * TagPreviewSheet contract:
 *   For `user` type the sheet expects a *handle* (calls getUserByHandle internally),
 *   so we pass `tag.matchToken` — NOT `tag.id` — as the sheet `id` prop.
 */
import React, { useState } from 'react';
import { Text, StyleSheet, Alert, type TextStyle, type StyleProp } from 'react-native';
import { router, type Href } from 'expo-router';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { color } from '../theme/tokens.ts';
import { navigateToProfile } from '../lib/navigateToProfile.ts';
import { TagPreviewSheet, type PreviewEntityType } from './TagPreviewSheet.tsx';
import { removeSelfTag } from '../services/tagging.ts';
import {
  buildSegments, mentionNavigationRoute, withWebLinks,
  type RichTextEntityType,
  type RichTextTag,
  type RichTextHashtag,
  type Segment, type WebLinkSegment,
} from './richTextSegments.ts';
import { errorCopy } from '../lib/errorCopy.ts';

// Re-export public types so consumers can import from 'RichText' as before.
export type { RichTextEntityType, RichTextTag, RichTextHashtag };

export interface RichTextProps {
  content: string;
  /** @mention spans from the API; web-link opt-in is independent of these annotations. */
  tags?: RichTextTag[];
  /** #hashtag spans from the API; web-link opt-in is independent of these annotations. */
  hashtagUsages?: RichTextHashtag[];
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  /** Suppress short-press navigation (long-press preview still works). */
  disableNavigation?: boolean;
  /** Colour override for @mentions on dark/inverted backgrounds. */
  mentionColor?: string;
  /** Colour override for #hashtags on dark/inverted backgrounds. */
  hashtagColor?: string;
  /** Opt-in web URL taps. Other consumers keep their existing text behavior. */
  onWebLinkPress?: (url: string) => void;
  /** A readable link color for the caller's background. */
  webLinkColor?: string;
  /**
   * When provided, long-pressing the viewer's own @mention shows a
   * "Remove this tag" action (calls DELETE /api/tags/:id).
   */
  currentUserId?: string;
}

// ── Navigation ─────────────────────────────────────────────────────────────────

/** Short-press navigation — routes that actually exist in the app. */
function navigateTag(tag: RichTextTag, currentUserId?: string) {
  if (tag.type === 'user') {
    // The profile owner handles the current viewer's own Passport.
    navigateToProfile(tag.matchToken, tag.id, currentUserId);
    return;
  }
  const route = mentionNavigationRoute(tag);
  if (route) router.push(route as Href);
}

function canNavigateShortPress(tag: RichTextTag): boolean {
  return mentionNavigationRoute(tag) !== null;
}

function navigateHashtag(slug: string) {
  router.push(`/hashtag/${slug}` as any);
}

// ── Preview state ──────────────────────────────────────────────────────────────

type PreviewState =
  | { kind: 'tag';     tag: RichTextTag }
  | { kind: 'hashtag'; hashtag: RichTextHashtag };

// ── Component ──────────────────────────────────────────────────────────────────

export function RichText({
  content,
  tags,
  hashtagUsages,
  style,
  numberOfLines,
  disableNavigation,
  mentionColor,
  hashtagColor,
  onWebLinkPress,
  webLinkColor,
  currentUserId,
}: RichTextProps) {
  const [selectedPreview, setPreview] = useState<PreviewState | null>(null);
  const [removedTagRowIds, setRemovedTagRowIds] = useState<Set<string>>(new Set());

  const hasTags     = (tags?.length ?? 0) > 0;
  const hasHashtags = (hashtagUsages?.length ?? 0) > 0;

  const webLinksEnabled = Boolean(onWebLinkPress && !disableNavigation);
  const baseSegments: Segment[] = hasTags || hasHashtags
    ? buildSegments(content, tags ?? [], hashtagUsages ?? [])
    : [{ kind: 'plain', text: content }];
  const segments = webLinksEnabled ? withWebLinks(baseSegments) : baseSegments;
  // A refreshed post can withdraw access while the sheet is still open.
  const target = selectedPreview?.kind === 'tag' && ['event', 'place'].includes(selectedPreview.tag.type) ? selectedPreview.tag : null;
  const withdrawn = target && !segments.some(seg =>
    seg.kind === 'mention' && seg.interactive && seg.tag.type === target.type &&
    seg.tag.id === target.id && seg.tag.matchToken === target.matchToken);
  const preview = withdrawn ? null : selectedPreview;
  if (withdrawn) setPreview(null);

  // ── Plain-text fast-path — existing consumers remain unchanged ──────────
  if (!hasTags && !hasHashtags && !webLinksEnabled) {
    return <Text style={style} numberOfLines={numberOfLines}>{content}</Text>;
  }

  // ── Position-based rendering ──────────────────────────────────────────────

  function renderSegment(seg: Segment | WebLinkSegment, i: number): React.ReactNode {
    if (seg.kind === 'plain') {
      return <Text key={i}>{seg.text}</Text>;
    }
    if (seg.kind === 'webLink') {
      return <Text
        key={i}
        style={[_s.webLink, webLinkColor ? { color: webLinkColor } : null]}
        accessibilityRole="link"
        onPress={() => onWebLinkPress?.(seg.url)}
        suppressHighlighting
      >{seg.text}</Text>;
    }

    if (seg.kind === 'mention') {
      // Self-removed tags render as plain text immediately without a round-trip
      if (seg.tag.tagRowId && removedTagRowIds.has(seg.tag.tagRowId)) {
        return <Text key={i}>{seg.displayText}</Text>;
      }
      if (!seg.interactive) {
        return <Text key={i}>{seg.displayText}</Text>;
      }
      const canNav = !disableNavigation && canNavigateShortPress(seg.tag);

      // Self-tag: long-press shows "Remove this tag" action sheet
      const isSelfTag =
        currentUserId &&
        seg.tag.type === 'user' &&
        seg.tag.id === currentUserId &&
        !!seg.tag.tagRowId;

      const handleLongPress = isSelfTag
        ? () => {
            const tagRowId = seg.tag.tagRowId!;
            Alert.alert(
              'Tag options',
              undefined,
              [
                {
                  text: 'Remove this tag',
                  style: 'destructive',
                  onPress: async () => {
                    const res = await removeSelfTag(tagRowId);
                    if (res.ok) {
                      setRemovedTagRowIds((prev) => new Set(prev).add(tagRowId));
                    } else {
                      Alert.alert('Could not remove tag', errorCopy(res.error, 'Please try again.'));
                    }
                  },
                },
                { text: 'View profile', onPress: () => setPreview({ kind: 'tag', tag: seg.tag }) },
                { text: 'Cancel', style: 'cancel' },
              ],
              { cancelable: true },
            );
          }
        : () => setPreview({ kind: 'tag', tag: seg.tag });

      return (
        <Text
          key={i}
          style={[_s.mention, mentionColor ? { color: mentionColor } : null]}
          accessibilityRole={canNav ? 'link' : 'text'}
          onPress={canNav ? () => navigateTag(seg.tag, currentUserId) : undefined}
          onLongPress={handleLongPress}
          suppressHighlighting={canNav}
        >
          {seg.displayText}
        </Text>
      );
    }

    // hashtag
    if (!seg.interactive) {
      return <Text key={i}>{seg.displayText}</Text>;
    }
    return (
      <Text
        key={i}
        style={[_s.hashtag, hashtagColor ? { color: hashtagColor } : null]}
        accessibilityRole={disableNavigation ? 'text' : 'link'}
        onPress={!disableNavigation ? () => navigateHashtag(seg.hashtag.slug) : undefined}
        onLongPress={() => setPreview({ kind: 'hashtag', hashtag: seg.hashtag })}
        suppressHighlighting={!disableNavigation}
      >
        {seg.displayText}
      </Text>
    );
  }

  // Plain chat messages do not need to mount a mention-preview sheet.
  if (!hasTags && !hasHashtags) {
    return <Text style={style} numberOfLines={numberOfLines}>{segments.map(renderSegment)}</Text>;
  }

  function handleSheetNavigate() {
    const p = preview;
    if (p?.kind === 'tag' && (p.tag.type === 'event' || p.tag.type === 'place')) {
      const route = mentionNavigationRoute(p.tag);
      if (route) closeThenNavigate(() => setPreview(null), route);
      else setPreview(null);
      return;
    }
    setPreview(null);
    if (!p) return;
    if (p.kind === 'tag') {
      if (canNavigateShortPress(p.tag)) navigateTag(p.tag, currentUserId);
    } else {
      navigateHashtag(p.hashtag.slug);
    }
  }

  const sheetType: PreviewEntityType = preview
    ? preview.kind === 'tag' ? preview.tag.type : 'hashtag'
    : 'hashtag';

  // TagPreviewSheet calls getUserByHandle for 'user' type, so pass the handle
  // (matchToken), not the UUID.  All other types use the entity UUID.
  const sheetId = preview
    ? preview.kind === 'tag'
      ? preview.tag.type === 'user'
        ? preview.tag.matchToken
        : preview.tag.id
      : preview.hashtag.slug
    : '';

  const sheetLabel = preview
    ? preview.kind === 'tag'
      ? `@${preview.tag.matchToken}`
      : `#${preview.hashtag.slug}`
    : '';

  return (
    <>
      <Text style={style} numberOfLines={numberOfLines}>
        {segments.map(renderSegment)}
      </Text>
      <TagPreviewSheet
        visible={!!preview}
        type={sheetType}
        id={sheetId}
        label={sheetLabel}
        onClose={() => setPreview(null)}
        onNavigate={handleSheetNavigate}
      />
    </>
  );
}

const _s = StyleSheet.create({
  mention: { color: color.signal, fontWeight: '600' },
  hashtag: { color: color.deep,   fontWeight: '600' },
  webLink: { color: color.deep, textDecorationLine: 'underline' },
});
