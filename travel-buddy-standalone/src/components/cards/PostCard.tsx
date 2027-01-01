/**
 * PostCard — shared card consolidating PulseFeedCard (post type) and
 * DiscoveryCardMessage into one component with type-based rendering.
 * Preserves all existing interaction callbacks from both cards.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { MapPin, MessageCircle, Bookmark } from 'lucide-react-native';
import { ActionStampIcon } from '../ui/ActionRowIcon.tsx';
import { POST_ACTION_ICON_SIZE, POST_ACTION_TOUCH_PAD } from '../PostActionRow.tsx';
import { CachedImage } from '../CachedImage.tsx';
import { OpenPostStop } from './OpenPostStop.tsx';
import { layout, space } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import { OfficialBadge } from '../OfficialBadge.tsx';
import { FeaturedBadge } from '../FeaturedBadge.tsx'; import { spokenValue } from '../../lib/spokenValue.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

export type PostCardType = 'post' | 'question' | 'hidden_gem' | 'itinerary' | 'plan' | 'discovery_message';

export interface PostCardProps {
  id: string;
  type: PostCardType;
  title?: string | null;
  caption?: string | null;
  city?: string | null;
  imageUrl?: string | null;
  authorName?: string | null;
  authorHandle?: string | null;
  timeAgo?: string;
  likeCount?: number;
  commentCount?: number;
  likedByMe?: boolean;
  savedByMe?: boolean;
  tags?: string[];
  /** When true, renders a VerifiedStamp badge next to the author name in the simplified row. */
  authorVerified?: boolean;
  /** When true, renders the Portava Official gold-shield badge next to the author name. */
  authorIsOfficial?: boolean;
  onPress: () => void;
  onLike?: () => void;
  onSave?: () => void;
  onComment?: () => void;
  /**
   * Replaces the plain caption <Text> with a pre-rendered node.
   * Use when the caption contains rich-text spans (@mentions, #hashtags) that
   * must be rendered through RichText rather than a bare Text element.
   * When provided, the `caption` prop is ignored for display purposes.
   */
  captionNode?: React.ReactNode;
  /**
   * Extra content rendered at the bottom of the card body.
   * Use for type-specific action rows (buttons, feedback menus, engagement bars).
   * Caller is responsible for providing a flexDirection:'row' View when needed.
   */
  actionsSlot?: React.ReactNode;
  /**
   * Override the outer card container style.
   * Use `{ marginBottom: 0 }` when the parent feed supplies its own separator.
   */
  cardStyle?: object;
  /**
   * Replaces the built-in simplified author row.
   * Pass the full AuthorRow from PulseFeedCard to preserve overflow actions
   * (delete, share, report, hide-from-feed) and highlight/avatar interactions.
   */
  authorRow?: React.ReactNode;
  /**
   * Non-null when this post has been featured by Portava.
   * The string value is the feature category (e.g. "best_hidden_gem").
   * Renders a gold FeaturedBadge above the type badge.
   */
  featuredByPortava?: string | null;
  /**
   * Rendered below the caption/captionNode when the post is in a different
   * language than the viewer's preferred language.  Callers compose this from
   * <TranslationToggle> so the card stays unaware of translation logic.
   */
  translationToggleNode?: React.ReactNode;
}

/** What the post is, in a word before its text. A plain post says nothing. */
const TYPE_WORD: Record<PostCardType, string | null> = {
  post:              null,
  question:          'Question',
  hidden_gem:        'Hidden gem',
  itinerary:         'Itinerary',
  plan:              'Open plan',
  discovery_message: null,
};

export function PostCard({
  type, title, caption, captionNode, city, imageUrl, authorName, authorHandle, timeAgo,
  likeCount, commentCount, likedByMe, savedByMe, tags, authorVerified, authorIsOfficial,
  onPress, onLike, onSave, onComment, actionsSlot, cardStyle, authorRow, featuredByPortava,
  translationToggleNode,
}: PostCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const typeWord = TYPE_WORD[type];
  const displayText = title ?? caption ?? null;
  const authorLine = authorHandle ? `@${authorHandle}` : authorName ?? null;

  return (
    // The card keeps its whole-card touch, but is not one accessibility stop:
    // the text opens the post, and the buttons inside (engagement, the
    // caller's actions and More options) are reached on their own.
    <Pressable
      style={({ pressed }) => [styles.card, cardStyle, pressed && { opacity: layout.pressedOpacity }]}
      onPress={onPress}
      accessible={false}
    >
      {/* Cover image */}
      {imageUrl && !imgFailed ? (
        <CachedImage
          source={{ uri: imageUrl }}
          style={styles.image}
          resizeMode="cover"
          onError={() => setImgFailed(true)}
        />
      ) : null}

      <View style={styles.body}>
        {captionNode || displayText ? null : <OpenPostStop label="Open post" onOpen={onPress} />}
        {/* Featured by Portava badge — rendered above the type badge */}
        {featuredByPortava ? (
          <FeaturedBadge category={featuredByPortava} size="sm" />
        ) : null}

        {/* Type badge */}
        {typeWord ? <Text style={styles.typeWord}>{typeWord}</Text> : null}

        {/* Author row — use authorRow slot when provided (full overflow/highlight/delete),
            otherwise fall back to the built-in simplified display */}
        {authorRow ?? (authorLine || timeAgo ? (
          <View style={styles.authorRow}>
            {authorLine ? (
              <Text style={styles.author} numberOfLines={1}>{authorLine}</Text>
            ) : null}
            {authorIsOfficial ? <OfficialBadge size="sm" /> : authorVerified ? <VerifiedStamp size="sm" /> : null}
            {timeAgo ? <Text style={styles.timeAgo}>{timeAgo}</Text> : null}
            {city ? <Text style={styles.city}>{city}</Text> : null}
          </View>
        ) : null)}

        {/* Post text — captionNode takes priority for rich-text rendering. It is
            the stop that opens the post, named as the whole card was. A card
            with no text has nothing to wrap: its stop is drawn first in the body. */}
        {captionNode || displayText ? (
          <View>
            <OpenPostStop label={displayText ?? 'Post'} onOpen={onPress} />
            {captionNode ?? <Text accessible={false} style={styles.text} numberOfLines={4}>{displayText}</Text>}
          </View>
        ) : null}

        {/* Translation toggle — rendered by caller when content language differs from viewer's */}
        {translationToggleNode ?? null}

        {/* Tags */}
        {tags && tags.length > 0 ? (
          <View style={styles.tags}>
            {tags.slice(0, 3).map((tag) => (
              <Text key={tag} style={styles.tagText}>{tag}</Text>
            ))}
          </View>
        ) : null}

        {/* Engagement bar */}
        {(onLike || onComment || onSave) ? (
          <View style={styles.engagementBar}>
            {onLike ? (
              <Pressable style={styles.engagementBtn} onPress={(e) => { e.stopPropagation?.(); onLike(); }} hitSlop={POST_ACTION_TOUCH_PAD}
                accessibilityRole="button" accessibilityLabel="Stamp" accessibilityValue={spokenValue(likeCount != null && String(likeCount))} accessibilityState={{ selected: !!likedByMe }} {...webState({ selected: !!likedByMe })}>
                <ActionStampIcon active={likedByMe} />
                {likeCount != null ? <Text style={styles.engagementCount}>{likeCount}</Text> : null}
              </Pressable>
            ) : null}
            {onComment ? (
              <Pressable style={styles.engagementBtn} onPress={(e) => { e.stopPropagation?.(); onComment(); }} hitSlop={POST_ACTION_TOUCH_PAD}
                accessibilityRole="button" accessibilityLabel="Comment" accessibilityValue={spokenValue(commentCount != null && String(commentCount))}>
                <MessageCircle size={POST_ACTION_ICON_SIZE} color={brand.ink} strokeWidth={2.1} />
                {commentCount != null ? <Text style={styles.engagementCount}>{commentCount}</Text> : null}
              </Pressable>
            ) : null}
            <View style={{ flex: 1 }} />
            {onSave ? (
              <Pressable style={styles.engagementBtn} onPress={(e) => { e.stopPropagation?.(); onSave(); }} hitSlop={POST_ACTION_TOUCH_PAD}
                accessibilityRole="button" accessibilityLabel={savedByMe ? 'Saved' : 'Save'} accessibilityState={{ selected: !!savedByMe }}>
                <Bookmark size={POST_ACTION_ICON_SIZE} color={brand.ink} fill={savedByMe ? brand.ink : 'none'} strokeWidth={2.1} />
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* actionsSlot — type-specific action rows from the caller */}
        {actionsSlot ?? null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: brand.paper,
    borderRadius: corner.card,
    overflow: 'hidden',
    shadowColor: brand.ink,
    shadowOpacity: 0.1,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 8 },
    elevation: 3,
    marginBottom: space.lg,
  },
  image: {
    width: '100%',
    height: 216,
  },
  body: {
    padding: space.lg,
    gap: space.sm,
  },
  typeWord: {
    ...voice.card,
    color: brand.strong,
  },
  authorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    columnGap: 8,
    flexWrap: 'wrap',
  },
  author: { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  timeAgo: { fontSize: 14, lineHeight: 19, color: brand.secondary },
  city: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: brand.secondary },
  text: { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.ink },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: space.md,
    rowGap: 2,
  },
  tagText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  engagementBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xl,
    paddingTop: space.sm,
  },
  engagementBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  engagementCount: { fontSize: 15, lineHeight: 19, fontWeight: '800', fontVariant: ['tabular-nums'], letterSpacing: -0.25, color: brand.ink },
});
