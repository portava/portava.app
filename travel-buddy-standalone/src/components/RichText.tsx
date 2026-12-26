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
 *   renders as plain `<Text>` with no regex processing and no interactivity.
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
import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { closeThenRun } from '../lib/deferredNavigate.ts';
import { color } from '../theme/tokens.ts';
import { navigateToProfile } from '../lib/navigateToProfile.ts';
import { TagPreviewSheet, type PreviewEntityType } from './TagPreviewSheet.tsx';
import { removeSelfTag } from '../services/tagging.ts';
import {
  buildSegments, mentionNavigationRoute,
  type RichTextEntityType,
  type RichTextTag,
  type RichTextHashtag,
  type Segment,
} from './richTextSegments.ts';
import { errorCopy } from '../lib/errorCopy.ts';

// Re-export public types so consumers can import from 'RichText' as before.
export type { RichTextEntityType, RichTextTag, RichTextHashtag };

export interface RichTextProps {
  content: string;
  /** @mention spans from the API. When absent AND hashtagUsages absent → plain text. */
  tags?: RichTextTag[];
  /** #hashtag spans from the API. When absent AND tags absent → plain text. */
  hashtagUsages?: RichTextHashtag[];
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  /** Suppress short-press navigation (long-press preview still works). */
  disableNavigation?: boolean;
  /** Colour override for @mentions on dark/inverted backgrounds. */
  mentionColor?: string;
  /** Colour override for #hashtags on dark/inverted backgrounds. */
  hashtagColor?: string;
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
  currentUserId,
}: RichTextProps) {
  const [selectedPreview, setPreview] = useState<PreviewState | null>(null);
  const [removedTagRowIds, setRemovedTagRowIds] = useState<Set<string>>(new Set());

  const hasTags     = (tags?.length ?? 0) > 0;
  const hasHashtags = (hashtagUsages?.length ?? 0) > 0;

  const segments = hasTags || hasHashtags ? buildSegments(content, tags ?? [], hashtagUsages ?? []) : [];
  // A refreshed post can withdraw access while the sheet is still open.
  const available = (selection: PreviewState) => segments.some(seg => {
    if (selection.kind === 'hashtag') {
      return seg.kind === 'hashtag' && seg.interactive && seg.hashtag.slug === selection.hashtag.slug;
    }
    const target = selection.tag;
    return seg.kind === 'mention' && seg.interactive && seg.tag.type === target.type
      && seg.tag.id === target.id && seg.tag.matchToken === target.matchToken
      && seg.tag.tagRowId === target.tagRowId
      && !(target.tagRowId && removedTagRowIds.has(target.tagRowId));
  });
  const preview = selectedPreview && available(selectedPreview) ? selectedPreview : null;
  const pending = React.useRef<PreviewState | null>(null);
  React.useLayoutEffect(() => {
    if (selectedPreview && !preview) setPreview(null);
    if (pending.current && (preview || !available(pending.current))) pending.current = null;
  });
  React.useLayoutEffect(() => {
    if (preview) return onDiscoveryScopeChange(() => setPreview(null));
  }, [preview]);
  React.useLayoutEffect(() => () => { pending.current = null; }, [currentUserId]);

  // ── Plain-text fast-path — no saved metadata → no interactivity ──────────
  if (!hasTags && !hasHashtags) {
    return <Text style={style} numberOfLines={numberOfLines}>{content}</Text>;
  }

  // ── Position-based rendering ──────────────────────────────────────────────

  // Nested text may be read as a single accessibility element. Make the
  // same previews and self-tag options available from its action menu.
  const actions = new Map<string, { label: string; run: () => void }>();

  function renderSegment(seg: Segment, i: number): React.ReactNode {
    if (seg.kind === 'plain') {
      return <Text key={i}>{seg.text}</Text>;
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

      actions.set('mention-' + i, {
        label: isSelfTag ? `Tag options for ${seg.displayText}` : `Preview ${seg.displayText}`,
        run: handleLongPress,
      });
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
    actions.set('hashtag-' + i, {
      label: `Preview ${seg.displayText}`,
      run: () => setPreview({ kind: 'hashtag', hashtag: seg.hashtag }),
    });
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

  function handleSheetNavigate(hashtagId?: string) {
    const p = preview;
    if (!p || pending.current) return;
    const scope = currentDiscoveryScope();
    pending.current = p;
    closeThenRun(() => setPreview(null), () => {
      if (pending.current !== p) return;
      pending.current = null;
      if (!isCurrentDiscoveryScope(scope)) return;
      if (p.kind === 'hashtag') {
        if (hashtagId) router.push(`/hashtag/${p.hashtag.slug}?savedHashtagId=${hashtagId}` as Href);
      } else if (canNavigateShortPress(p.tag)) {
        navigateTag(p.tag, currentUserId);
      }
    });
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

  const spans = segments.map(renderSegment);
  return (
    <>
      <Text
        style={style} numberOfLines={numberOfLines}
        accessibilityActions={actions.size ? Array.from(actions, ([name, { label }]) => ({ name, label })) : undefined}
        onAccessibilityAction={actions.size ? e => actions.get(e.nativeEvent.actionName)?.run() : undefined}
      >
        {spans}
      </Text>
      <TagPreviewSheet
        visible={!!preview}
        type={sheetType}
        id={sheetId}
        userId={preview?.kind === 'tag' && preview.tag.type === 'user' ? preview.tag.id : undefined}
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
});
