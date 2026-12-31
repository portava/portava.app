import { PostReferenceCover } from './PostReferenceCard.tsx';
import { ImagePressable } from './ui/ImagePressable.tsx';
import { POST_REFERENCE_MEDIA_TYPE } from '../services/postDestinations.ts';
/**
 * FollowingHighlightsStrip — horizontal stories-style tray for the Explore tab.
 *
 * Shows avatars with gradient rings for followed users who have active highlights.
 * Tapping an avatar opens HighlightViewer for that user's highlights.
 * The ring mutes to grey once all highlights have been viewed in the current session.
 *
 * Poster rule: the avatar inside each ring always shows the user's avatarUrl.
 * The first highlight's mediaThumbnailUrl is used when rendering a thumbnail fallback
 * — never the raw mediaUrl for video highlights (which would break as an <Image> src).
 * A ▶ badge is overlaid on the ring when the user's first highlight is a video.
 */
import React, { useState } from 'react';
import {
  View, Text, ScrollView, StyleSheet, Pressable,
} from 'react-native';
import { HighlightRing } from './HighlightRing.tsx';
import { viewedHighlightIds } from '../hooks/useHighlightRingState.ts';
import { HighlightViewer } from './HighlightViewer.tsx';
import { avatar } from '../theme/tokens.ts'; import { brand } from '../theme/brand.ts'; import { primaryIdentityText } from '../lib/displayIdentity.ts';
import { wordGrowth } from '../theme/textRoom.ts';
import type { HighlightFeedUser, HighlightErrorKind } from '../services/highlights.ts';
import { useSession } from '../context/SessionContext.tsx';
import { DisplayMediaImage } from './ui/DisplayMediaImage.tsx';

const AVATAR_SIZE = avatar.s72;

/** The colours of a surface that is not paper, such as the inbox in the dark. */
export interface StripTone { ground: string; words: string; quiet: string; soft: string; action: string; actionWords: string }

interface Props {
  tone?: StripTone;
  users: HighlightFeedUser[];
  sessionViewedIds: Set<string>;
  onMarkViewed: (ids: string[]) => void;
  /**
   * §28.11. Non-null when the feed could not be READ. An unreadable feed and a
   * feed with nothing in it are different facts and must not be the same
   * picture: the server refuses with `degraded_unavailable` rather than
   * answering `{ users: [] }` from a follow-graph lookup that failed, and this
   * tray disappearing was that refusal being re-stated as the claim.
   *
   * With `users` non-empty it means the read stopped part-way (a later page of
   * the server's §12 cursor walk was refused): the tray holds what was read and
   * ends with a notice, rather than looking complete.
   */
  unreadable?: HighlightErrorKind | null;
  /** Retry the feed read. Only offered for a failure that can be retried. */
  onRetry?: () => void;
  onViewerClose?: () => void;
}

/**
 * Resolve the poster URI to render inside the ring for a user's first highlight.
 * Prefers mediaThumbnailUrl; falls back to mediaUrl only for image highlights.
 * Returns null for video highlights with no thumbnail (grey placeholder shown).
 */
function resolveRingPosterUri(user: HighlightFeedUser): string | null {
  // Prefer user avatar — it's always safe to render in an <Image>
  if (user.avatarUrl) return user.avatarUrl;

  const first = user.highlights[0];
  if (!first || first.mediaType === POST_REFERENCE_MEDIA_TYPE) return null;

  // For video highlights, only use a dedicated thumbnail — never the raw video URL
  if (first.mediaType.startsWith('video/')) {
    return first.mediaThumbnailUrl ?? null;
  }

  // Image highlights: thumbnail preferred, raw URL acceptable
  return first.mediaThumbnailUrl ?? first.mediaUrl;
}

export function FollowingHighlightsStrip({
  users, sessionViewedIds, onMarkViewed, unreadable = null, onRetry, onViewerClose, tone,
}: Props) {
  const words = tone && { color: tone.words }, quiet = tone && { color: tone.quiet }, action = tone && { backgroundColor: tone.action }, actionWords = tone && { color: tone.actionWords };
  const { userId: currentUserId } = useSession();
  const [viewingUserId, setViewingUserId] = useState<string | null>(null);
  const viewingUser = users.find(user => user.userId === viewingUserId);

  // §28.11. The read failed and we have nothing to show. Say that. Rendering
  // null here would put the same picture on screen as "nobody you follow has
  // posted", which is a claim about other people that we have no basis for.
  if (users.length === 0 && unreadable) {
    // `feature_disabled` is permanent on this build; everything else is worth
    // another try. Offering a retry that can never work is its own small lie.
    const retryable = unreadable !== 'feature_disabled';
    return (
      <View style={[styles.wrapper, tone && { backgroundColor: tone.ground }]}>
        <View style={[styles.unreadableRow, tone && { backgroundColor: tone.soft }]}>
          <Text style={[styles.unreadableText, words]}>
            {unreadable === 'feature_disabled'
              ? 'Highlights are not available on this version.'
              : 'We could not load Highlights from people you follow.'}
          </Text>
          {retryable && onRetry ? (
            <Pressable
              onPress={onRetry}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Retry loading highlights"
              style={[styles.retry, action]}
            >
              <Text style={[styles.unreadableRetry, actionWords]}>Retry</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  }

  if (users.length === 0) return null;

  const handleClose = () => {
    if (viewingUser) {
      const watched = viewingUser.highlights.filter(h => viewedHighlightIds.has(h.id)).map(h => h.id);
      if (watched.length) onMarkViewed(watched);
    }
    setViewingUserId(null);
    onViewerClose?.();
  };

  return (
    <View style={[styles.wrapper, tone && { backgroundColor: tone.ground }]}>
      <ScrollView keyboardShouldPersistTaps="handled"
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.content}
      >
        {users.map((u) => {
          const allViewed = u.highlights.every(
            (h) => h.viewedByMe || sessionViewedIds.has(h.id),
          );
          const label = primaryIdentityText(u);
          const firstHighlight = u.highlights[0];
          const mediaType = firstHighlight?.mediaType;
          const posterUri = resolveRingPosterUri(u);

          return (
            <ImagePressable
              key={u.userId}
              style={styles.item}
              onPress={() => setViewingUserId(u.userId)}
              accessibilityRole="button"
              accessibilityLabel={`View ${label}'s highlights`} accessibilityValue={{ text: `${allViewed ? "All viewed" : "New highlights"}${mediaType?.startsWith('video/') ? ', Video' : ''}` }}
            >
              <HighlightRing hasActive allViewed={allViewed} size={AVATAR_SIZE} mediaType={mediaType}>
                {posterUri ? (
                  // posterUri may be a profile-media avatar or a post-media
                  // highlight thumbnail/still — both are private buckets, so
                  // this must go through the signed-URL hydration layer
                  // (DisplayMediaImage/useHydratedMedia) rather than binding
                  // straight to <Image>.
                  <DisplayMediaImage
                    uri={posterUri}
                    width={AVATAR_SIZE}
                    height={AVATAR_SIZE}
                    style={styles.avatar}
                    resizeMode="cover"
                    fallback={
                      <View style={[styles.avatar, styles.avatarFallback, tone && { backgroundColor: tone.soft }]}>
                        <Text style={styles.avatarInitial}>
                          {label.replace(/^@/, '')[0].toUpperCase()}
                        </Text>
                      </View>
                    }
                    testID={`following-highlight-avatar-${u.userId}`}
                  />
                ) : firstHighlight?.mediaType === POST_REFERENCE_MEDIA_TYPE ? (
                  <PostReferenceCover uri={firstHighlight.mediaUrl} />
                ) : (
                  <View style={[styles.avatar, styles.avatarFallback, tone && { backgroundColor: tone.soft }]}>
                    <Text style={styles.avatarInitial}>
                      {label.replace(/^@/, '')[0].toUpperCase()}
                    </Text>
                  </View>
                )}
              </HighlightRing>
              <Text maxFontSizeMultiplier={wordGrowth(label, 14, 88)}
                style={[styles.name, words, allViewed && styles.nameMuted, allViewed && quiet]}
                numberOfLines={2}
              >
                {label}
              </Text>
            </ImagePressable>
          );
        })}
        {unreadable ? (
          // §28.11, the PARTIAL case: these rings are what was read, not
          // everyone. `feature_disabled` cannot occur after a page was read,
          // but the retry rule is the same as the empty case above.
          <View style={styles.partialItem} testID="following-highlights-partial">
            <Text style={[styles.partialText, quiet]} numberOfLines={3}>
              We could not load all Highlights from people you follow.
            </Text>
            {unreadable !== 'feature_disabled' && onRetry ? (
              <Pressable
                onPress={onRetry}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Retry loading highlights"
                style={[styles.retry, action]}
              >
                <Text style={[styles.unreadableRetry, actionWords]}>Retry</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </ScrollView>

      {viewingUser && (
        <HighlightViewer
          visible
          highlights={viewingUser.highlights}
          currentUserId={currentUserId ?? undefined}
          onClose={handleClose}
          onDeleted={handleClose}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { backgroundColor: brand.paper },
  content: { paddingHorizontal: 16, paddingVertical: 14, gap: 10 },
  item: { alignItems: 'center', width: 90 },
  avatar: { width: AVATAR_SIZE, height: AVATAR_SIZE, borderRadius: AVATAR_SIZE / 2 },
  avatarFallback: { backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 27, fontWeight: '900', letterSpacing: -0.8, color: brand.paper },
  name: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, marginTop: 9, maxWidth: 90, textAlign: 'center' },
  nameMuted: { fontWeight: '600', color: brand.secondary },
  unreadableRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14, marginHorizontal: 16, marginVertical: 12, borderRadius: 20, backgroundColor: brand.soft, paddingLeft: 18, paddingRight: 8, paddingVertical: 8 },
  unreadableText: { flex: 1, fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.ink },
  retry: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', borderRadius: 22, backgroundColor: brand.ink, paddingHorizontal: 18, paddingVertical: 10 },
  unreadableRetry: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  partialItem: { width: 180, justifyContent: 'center', gap: 8 },
  partialText: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary },
});
