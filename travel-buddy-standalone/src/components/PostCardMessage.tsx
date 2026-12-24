/**
 * PostCardMessage — renders a post_card system message as a rich inline card.
 *
 * Parses the JSON body (set by ShareSheet when a user shares a post into a
 * Telegraph thread) and shows:
 * - Author row (avatar + name/handle)
 * - Thumbnail (if the post had media)
 * - Content snippet
 * - Location (coarse city/country only — never exact coordinates)
 * - Like / comment counts
 * - Action row: View Post → opens /post/[id]
 *
 * TELEGRAPH §5.3 — REVOCATION. This card used to be a frozen snapshot: the
 * JSON the sender serialised, rendered forever, with no refetch and no
 * authorization call, so a post deleted or made private after sharing still
 * showed in full inside the thread. When a `threadId` is supplied the card now
 * re-resolves the post FOR THIS VIEWER on every mount
 * (`features/telegraph/sharing/useShareRevocation.ts`) and renders a revoked
 * notice instead of the snapshot when the source is gone. Without a threadId —
 * a surface that has not been wired yet — behaviour is byte-identical to
 * before, which is why this is additive rather than a rewrite.
 *
 * TELEGRAPH §30A.20 — LIVE, NOT A SNAPSHOT (census T413 / T448). When the
 * resolve answers, the card draws the SERVER's projection of the post for this
 * viewer — its current text, image and author handle, and its deep link — and
 * nothing the sender serialised except their own caption: not the author name
 * or avatar, not the counts, not the location they captured. Loading draws
 * nothing from the post; a resolve that was possible and failed draws the
 * reference only (`features/telegraph/sharing/legacyCardView.ts`).
 */
import React from 'react';
import { useSharedCardWidth } from '../features/telegraph/sharing/useSharedCardWidth.ts';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { MapPin, MessageCircle } from 'lucide-react-native'; import { ExternalLink } from './icons/directional.tsx';
import { StampIcon } from './stamps/StampIcon.tsx';
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx';
import { DisplayMediaImage } from './ui/DisplayMediaImage.tsx'; import { messageTreeMediaOrNull } from '../features/telegraph/media/messageTreeMedia.ts';
import { hasSharedMessageMedia, SharedPostMediaMessage } from '../features/telegraph/sharing/SharedMessageMedia.tsx';
import { Avatar } from './ui/Avatar.tsx';
import { space, radius, type as t } from '../theme/tokens.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { useShareRevocation, revokedLabel } from '../features/telegraph/sharing/useShareRevocation.ts'; import type { SharedCardTruth } from '../features/telegraph/sharing/shareApi.ts';
import { legacyCardMode, REFERENCE_COPY } from '../features/telegraph/sharing/legacyCardView.ts'; import { placeWithCountry, tr } from '../i18n/index.ts';

type Href = Parameters<typeof router.push>[0];

export interface PostCardPayload {
  postId: string;
  permalink?: string;
  authorName?: string;
  authorHandle?: string;
  authorAvatar?: string | null;
  snippet?: string;
  thumbnail?: string | null;
  city?: string | null;
  country?: string | null;
  likeCount?: number;
  commentCount?: number;
  caption?: string;
}

function parsePayload(body: string): PostCardPayload | null {
  try {
    const parsed = JSON.parse(body) as Partial<PostCardPayload>;
    if (typeof parsed.postId !== 'string' || !parsed.postId) return null;
    return parsed as PostCardPayload;
  } catch {
    return null;
  }
}

/** Bubble width cap, shared by the card wrap and its thumbnail. */
const CARD_MAX_WIDTH = 280;
const THUMBNAIL_HEIGHT = 110;
const AVATAR_SIZE = 26;

function locationLabel(p: PostCardPayload): string | null {
  // Both are stored in English. Only the country has a name of its own in each language.
  return placeWithCountry(p.city, p.country) || null;
}

interface Props {
  body: string;
  mine: boolean;
  /** §5.3: supply this and the card becomes revocable. Omit it and nothing changes. */
  threadId?: string | null;
  messageId?: string | null; /** census-telegraph T448: the server's truth for this card (the message's `card`). Present ⇒ no request of the card's own. */ serverCard?: SharedCardTruth | null;
}
export function PostCardMessage({ body, mine, threadId = null, messageId = null, serverCard = null }: Props) {
  const { palette, styles: card } = useTelegraphTheme(makeCardStyles);
  const width = useSharedCardWidth();
  const payload = parsePayload(body);
  const revocation = useShareRevocation(
    threadId,
    payload ? { objectType: 'POST', objectId: payload.postId, messageId } : null,
  serverCard);
  const mode = legacyCardMode(revocation, Boolean(threadId && payload));

  if (revocation.state === 'unavailable') {
    return (
      <View style={[card.wrap, { width }, card.wrapRevoked, mine && card.wrapMine]} testID="post-card-revoked">
        <Text style={[card.fallback, mine && { color: palette.sentText + 'AA' }]}>
          {revokedLabel(revocation.reason)}
        </Text>
      </View>
    );
  }

  if (!payload) {
    return (
      <View style={[card.wrap, { width }, mine && card.wrapMine]}>
        <Text style={[card.fallback, mine && { color: palette.sentText + 'AA' }]}>{tr('telegraph.sharedPost')}</Text>
      </View>
    );
  }

  if (mode === 'loading') {
    return (
      <View style={[card.wrap, { width }, mine && card.wrapMine]} testID="post-card-loading">
        <Text style={[card.fallback, mine && { color: palette.sentText + 'AA' }]}>{tr('common.loading')}</Text>
      </View>
    );
  }

  const openPostRef = () => router.push(`/post/${encodeURIComponent(payload.postId)}` as Href);

  if (mode === 'reference') {
    return (
      <View style={[card.wrap, { width }, mine && card.wrapMine]} testID="post-card-reference">
        <Text style={[card.brandLabel, mine && { color: palette.sentText + 'BB' }]}>{tr('telegraph.post2')}</Text>
        {payload.caption ? (
          <Text style={[card.caption, mine && card.captionMine]} numberOfLines={2}>"{payload.caption}"</Text>
        ) : null}
        <Text style={[card.fallback, mine && { color: palette.sentText + 'AA' }]}>{REFERENCE_COPY}</Text>
        <View style={card.actions}>
          <Pressable style={card.actionBtn} onPress={openPostRef} testID="post-card-view">
            <ExternalLink size={11} color={mine ? palette.sentText : palette.operational} />
            <Text style={[card.actionLabel, mine && card.actionLabelMine]}>{tr('telegraph.viewPost')}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const live = mode === 'live' && revocation.resolved?.available ? revocation.resolved : null;
  if (live) {
    const p = live.projection;
    if (hasSharedMessageMedia(p)) return <SharedPostMediaMessage projection={p} messageId={messageId}
      caption={payload.caption} width={width} testID="post-card-live" />;
    const handle = p.subtitle && p.subtitle.startsWith('@') ? p.subtitle.slice(1) : null;
    return (
      <View style={[card.wrap, { width }, mine && card.wrapMine]} testID="post-card-live">
        <View style={card.header}>
          <View style={card.brandBadge}>
            <ExternalLink size={11} color={palette.operationalOn} />
          </View>
          <Text style={[card.brandLabel, mine && { color: palette.sentText + 'BB' }]}>{tr('telegraph.post2')}</Text>
        </View>
        {handle ? (
          <UserIdentityLink groupIdentityText userId="" handle={handle} testID="post-card-author-identity">
            <Text style={[card.authorName, mine && card.authorNameMine]} numberOfLines={1}>@{handle}</Text>
          </UserIdentityLink>
        ) : null}
        <Text style={[card.snippet, mine && card.snippetMine]} numberOfLines={3}>{p.title}</Text>
        {payload.caption ? (
          <Text style={[card.caption, mine && card.captionMine]} numberOfLines={2}>"{payload.caption}"</Text>
        ) : null}
        <View style={card.actions}>
          <Pressable style={card.actionBtn} onPress={() => router.push(p.deepLink as Href)} testID="post-card-view">
            <ExternalLink size={11} color={mine ? palette.sentText : palette.operational} />
            <Text style={[card.actionLabel, mine && card.actionLabelMine]}>{tr('telegraph.viewPost')}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // `legacy`: no thread to resolve in — the pre-§5 card, unchanged.
  const loc = locationLabel(payload);
  // census T446: the sender serialised these URLs; only Portava storage is fetched.
  const authorAvatar = messageTreeMediaOrNull(payload.authorAvatar);
  const thumbnail = messageTreeMediaOrNull(payload.thumbnail);
  const authorLabel =
    payload.authorName ||
    (payload.authorHandle ? `@${payload.authorHandle}` : tr('telegraph.aTraveler'));

  const openPost = () =>
    router.push(`/post/${encodeURIComponent(payload.postId)}` as any);

  return (
    <View style={[card.wrap, { width }, mine && card.wrapMine]}>
      {/* Header — brand + author */}
      <View style={card.header}>
        <View style={card.brandBadge}>
          <ExternalLink size={11} color={palette.operationalOn} />
        </View>
        <Text style={[card.brandLabel, mine && { color: palette.sentText + 'BB' }]}>{tr('telegraph.post2')}</Text>
      </View>

      {/* Author row — tappable identity */}
      <UserIdentityLink groupIdentityText
        userId=""
        handle={payload.authorHandle ?? null}
        testID="post-card-author-identity"
      >
        <View style={card.authorRow}>
          {/* Avatar hydrates the private-bucket URL and degrades to initials.
              The bare <Image> here rendered an empty circle on every shared
              post once profile-media went private. */}
          <Avatar uri={authorAvatar} name={authorLabel} kind="person" size={AVATAR_SIZE} />
          <View style={{ flex: 1 }}>
            <Text style={[card.authorName, mine && card.authorNameMine]} numberOfLines={1}>
              {authorLabel}
            </Text>
            {payload.authorHandle && payload.authorName ? (
              <Text style={[card.authorHandle, mine && card.authorHandleMine]} numberOfLines={1}>
                @{payload.authorHandle}
              </Text>
            ) : null}
          </View>
        </View>
      </UserIdentityLink>

      {/* Thumbnail — the shared post's own media, so a post-media reference
          that needs hydrating and a visible state when it cannot be shown. */}
      {thumbnail ? (
        <DisplayMediaImage
          uri={thumbnail}
          width={CARD_MAX_WIDTH}
          height={THUMBNAIL_HEIGHT}
          resizeMode="cover"
          style={card.thumbnail}
          alt={payload.snippet ?? tr('telegraph.sharedPost')}
        />
      ) : null}

      {/* Snippet */}
      {payload.snippet ? (
        <Text style={[card.snippet, mine && card.snippetMine]} numberOfLines={3}>
          {payload.snippet}
        </Text>
      ) : null}

      {/* Location + counts */}
      <View style={card.metaRow}>
        {loc ? (
          <>
            <MapPin size={11} color={mine ? palette.sentText + 'AA' : palette.mute} />
            <Text style={[card.meta, mine && card.metaMine]} numberOfLines={1}>{loc}</Text>
          </>
        ) : null}
        {typeof payload.likeCount === 'number' ? (
          <View style={card.count}>
            <StampIcon size={10} color={mine ? palette.sentText + 'AA' : palette.mute} />
            <Text style={[card.meta, mine && card.metaMine]}>{payload.likeCount}</Text>
          </View>
        ) : null}
        {typeof payload.commentCount === 'number' ? (
          <View style={card.count}>
            <MessageCircle size={10} color={mine ? palette.sentText + 'AA' : palette.mute} />
            <Text style={[card.meta, mine && card.metaMine]}>{payload.commentCount}</Text>
          </View>
        ) : null}
      </View>

      {/* Caption from sender */}
      {payload.caption ? (
        <Text style={[card.caption, mine && card.captionMine]} numberOfLines={2}>
          "{payload.caption}"
        </Text>
      ) : null}

      {/* Action */}
      <View style={card.actions}>
        <Pressable style={card.actionBtn} onPress={openPost}>
          <ExternalLink size={11} color={mine ? palette.sentText : palette.operational} />
          <Text style={[card.actionLabel, mine && card.actionLabelMine]}>{tr('telegraph.viewPost')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

// census T123/T124: the scheme's colours; a card the viewer SENT is a sent bubble
// (it was vermilion), and the Post mark and View Post are the operational teal.
const makeCardStyles = (p: TelegraphPalette) => StyleSheet.create({
  wrap: {
    backgroundColor: p.surfaceRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: p.recvBorder,
    borderBottomStartRadius: 4,
    padding: space.md,
    gap: 6,
    maxWidth: CARD_MAX_WIDTH,
  },
  wrapMine: {
    backgroundColor: p.sentBubble,
    borderColor: p.sentBubble,
    borderBottomStartRadius: radius.lg,
    borderBottomEndRadius: 4,
  },
  /** §5.3 revoked state — dashed, unfilled, and carrying nothing from the source. */
  wrapRevoked: {
    borderStyle: 'dashed',
    backgroundColor: 'transparent',
  },
  fallback: { ...t.small, color: p.mute, fontStyle: 'italic' },

  header: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  brandBadge: { width: 18, height: 18, borderRadius: 5, backgroundColor: p.operational, alignItems: 'center', justifyContent: 'center' },
  brandLabel: { ...t.stamp, fontFamily: 'Courier', fontSize: 9, color: p.operational, letterSpacing: 1, flex: 1 },

  authorRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  authorName: { ...t.bodyStrong, color: p.recvText, fontWeight: '700', fontSize: 13 },
  authorNameMine: { color: p.sentText },
  authorHandle: { ...t.small, color: p.mute, fontSize: 11 },
  authorHandleMine: { color: p.sentText + 'BB' },

  thumbnail: { width: '100%', borderRadius: radius.sm, backgroundColor: p.haze },

  snippet: { ...t.small, color: p.recvText, fontSize: 13, lineHeight: 17 },
  snippetMine: { color: p.sentText },

  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, flexWrap: 'wrap' },
  meta: { ...t.small, color: p.mute, fontSize: 11 },
  metaMine: { color: p.sentText + 'BB' },
  count: { flexDirection: 'row', alignItems: 'center', gap: 2, marginStart: 4 },

  caption: { ...t.small, color: p.faint, fontSize: 11, fontStyle: 'italic', lineHeight: 15 },
  captionMine: { color: p.sentText + '99' },

  actions: { flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.haze, marginTop: 2, paddingTop: 6 },
  actionBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, paddingVertical: 4 },
  actionLabel: { ...t.small, color: p.operational, fontWeight: '700', fontSize: 10 },
  actionLabelMine: { color: p.sentText },
});
