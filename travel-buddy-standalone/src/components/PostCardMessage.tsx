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
import { View, Text, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { Image as ImageIcon, MessageCircle } from 'lucide-react-native';
import { StampIcon } from './stamps/StampIcon.tsx';
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx';
import { DisplayMediaImage } from './ui/DisplayMediaImage.tsx'; import { messageTreeMediaOrNull } from '../features/telegraph/media/messageTreeMedia.ts';
import { hasSharedMessageMedia, SharedPostMediaMessage } from '../features/telegraph/sharing/SharedMessageMedia.tsx';
import { Avatar } from './ui/Avatar.tsx';
import { avatar } from '../theme/tokens.ts';
import { MessageTicket, TicketNote, TicketStub, useTicketInk } from '../features/telegraph/ui/MessageTicket.tsx'; import { say } from '../features/telegraph/ui/look.ts';
import { useShareRevocation, revokedLabel } from '../features/telegraph/sharing/useShareRevocation.ts'; import type { SharedCardTruth } from '../features/telegraph/sharing/shareApi.ts';
import { legacyCardMode, REFERENCE_COPY } from '../features/telegraph/sharing/legacyCardView.ts';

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

const PHOTO_HEIGHT = 148;

function locationLabel(p: PostCardPayload): string | null {
  const parts = [p.city, p.country].filter((x): x is string => Boolean(x));
  return parts.length ? parts.join(', ') : null;
}

interface Props {
  body: string;
  mine: boolean;
  /** §5.3: supply this and the card becomes revocable. Omit it and nothing changes. */
  threadId?: string | null;
  messageId?: string | null; /** census-telegraph T448: the server's truth for this card (the message's `card`). Present ⇒ no request of the card's own. */ serverCard?: SharedCardTruth | null;
}
export function PostCardMessage({ body, mine, threadId = null, messageId = null, serverCard = null }: Props) {
  const ink = useTicketInk(mine);
  const width = useSharedCardWidth();
  const payload = parsePayload(body);
  const revocation = useShareRevocation(
    threadId,
    payload ? { objectType: 'POST', objectId: payload.postId, messageId } : null,
  serverCard);
  const mode = legacyCardMode(revocation, Boolean(threadId && payload));

  if (revocation.state === 'unavailable') return <TicketNote mine={mine} dashed text={revokedLabel(revocation.reason)} testID="post-card-revoked" />;

  if (!payload) return <TicketNote mine={mine} text="Shared post" />;

  if (mode === 'loading') return <TicketNote mine={mine} text="Loading…" testID="post-card-loading" />;

  const caption = payload.caption ? `"${payload.caption}"` : null;
  const openPostRef = () => router.push(`/post/${encodeURIComponent(payload.postId)}` as Href);

  if (mode === 'reference') {
    return (
      <TicketNote mine={mine} testID="post-card-reference" kind="Post" KindIcon={ImageIcon} caption={caption} text={REFERENCE_COPY}>
        <TicketStub mine={mine} action={{ label: 'View Post', onPress: openPostRef, testID: 'post-card-view' }} />
      </TicketNote>
    );
  }

  const live = mode === 'live' && revocation.resolved?.available ? revocation.resolved : null;
  if (live) {
    const p = live.projection;
    if (hasSharedMessageMedia(p)) return <SharedPostMediaMessage projection={p} messageId={messageId}
      caption={payload.caption} width={width} testID="post-card-live" />;
    const handle = p.subtitle && p.subtitle.startsWith('@') ? p.subtitle.slice(1) : null;
    return (
      <MessageTicket mine={mine} testID="post-card-live" kind="Post" KindIcon={ImageIcon}
        action={{ label: 'View Post', onPress: () => router.push(p.deepLink as Href), testID: 'post-card-view' }}>
        {handle ? (
          <UserIdentityLink groupIdentityText userId="" handle={handle} testID="post-card-author-identity">
            <Text style={[s.author, { color: ink.words }]} numberOfLines={1}>@{handle}</Text>
          </UserIdentityLink>
        ) : null}
        <Text style={[s.words, { color: ink.words }]} numberOfLines={4}>{p.title}</Text>
        {caption ? <Text style={[s.words, { color: ink.words }]}>{caption}</Text> : null}
      </MessageTicket>
    );
  }

  // `legacy`: no thread to resolve in — the pre-§5 card, unchanged.
  const loc = locationLabel(payload);
  // census T446: the sender serialised these URLs; only Portava storage is fetched.
  const authorAvatar = messageTreeMediaOrNull(payload.authorAvatar);
  const thumbnail = messageTreeMediaOrNull(payload.thumbnail);
  const authorLabel =
    payload.authorName ||
    (payload.authorHandle ? `@${payload.authorHandle}` : 'A traveler');

  const openPost = () =>
    router.push(`/post/${encodeURIComponent(payload.postId)}` as any);

  return (
    <MessageTicket mine={mine} kind="Post" KindIcon={ImageIcon}
      // The shared post's own media, so a post-media reference that needs hydrating and a visible state when it cannot be shown.
      photo={thumbnail ? (
        <DisplayMediaImage uri={thumbnail} width={width} height={PHOTO_HEIGHT} resizeMode="cover" style={s.photo} alt={payload.snippet ?? 'Shared post'} />
      ) : null}
      action={{ label: 'View Post', onPress: openPost }}
    >
      {/* Author row — tappable identity */}
      <UserIdentityLink groupIdentityText
        userId=""
        handle={payload.authorHandle ?? null}
        testID="post-card-author-identity"
      >
        <View style={s.authorRow}>
          {/* Avatar hydrates the private-bucket URL and degrades to initials.
              The bare <Image> here rendered an empty circle on every shared
              post once profile-media went private. */}
          <Avatar uri={authorAvatar} name={authorLabel} kind="person" size={avatar.s34} />
          <View style={s.grow}>
            <Text style={[s.author, { color: ink.words }]} numberOfLines={1}>
              {authorLabel}
            </Text>
            {payload.authorHandle && payload.authorName ? (
              <Text style={[s.meta, { color: ink.quiet }]} numberOfLines={1}>
                @{payload.authorHandle}
              </Text>
            ) : null}
          </View>
        </View>
      </UserIdentityLink>

      {payload.snippet ? <Text style={[s.words, { color: ink.words }]} numberOfLines={4}>{payload.snippet}</Text> : null}

      {/* Location + counts */}
      {loc ? <Text style={[s.meta, { color: ink.quiet }]} numberOfLines={1}>{loc}</Text> : null}
      {typeof payload.likeCount === 'number' || typeof payload.commentCount === 'number' ? (
        <View style={s.counts}>
          {typeof payload.likeCount === 'number' ? (
            <View style={s.count}>
              <StampIcon size={15} color={ink.quiet} />
              <Text style={[s.meta, s.number, { color: ink.quiet }]}>{payload.likeCount}</Text>
            </View>
          ) : null}
          {typeof payload.commentCount === 'number' ? (
            <View style={s.count}>
              <MessageCircle size={15} strokeWidth={2.2} color={ink.quiet} />
              <Text style={[s.meta, s.number, { color: ink.quiet }]}>{payload.commentCount}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
      {caption ? <Text style={[s.words, { color: ink.words }]}>{caption}</Text> : null}
    </MessageTicket>
  );
}

// census T123/T124: the scheme's colours, all of them from the ticket (features/telegraph/ui/MessageTicket.tsx).
const s = StyleSheet.create({
  photo: { width: '100%' },
  grow: { flex: 1 },
  authorRow: { flexDirection: 'row', alignItems: 'center', gap: 9, marginVertical: 2 },
  author: { ...say.button },
  words: { ...say.body, marginTop: 2 },
  meta: { ...say.small },
  number: { fontVariant: ['tabular-nums'] },
  counts: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 2 },
  count: { flexDirection: 'row', alignItems: 'center', gap: 5 },
});
