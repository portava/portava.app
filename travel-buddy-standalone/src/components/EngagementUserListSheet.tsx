/**
 * EngagementUserListSheet — reusable bottom sheet showing who liked / reacted to content.
 *
 * Works for posts, comments, highlights, memories, reactions.
 * Supports cursor-based pagination and an inline follow button per row.
 *
 * Usage:
 *   <EngagementUserListSheet
 *     visible={likerSheetOpen}
 *     targetType="post_like"
 *     targetId={postId}
 *     title="Liked by"
 *     onClose={() => setLikerSheetOpen(false)}
 *   />
 *
 *   // For a specific reaction emoji:
 *   <EngagementUserListSheet
 *     visible={reactionSheetOpen}
 *     targetType="post_reaction"
 *     targetId={postId}
 *     reactionType="❤️"
 *     title="❤️ Reactions"
 *     onClose={() => setReactionSheetOpen(false)}
 *   />
 */
import React, { useLayoutEffect, useRef, useState, useCallback } from 'react';
import { useSession } from '../context/SessionContext.tsx';
import {
  View,
  Text,
  Pressable,
  FlatList,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { Modal } from './ui/Modal.tsx';
import { Avatar } from './ui/Avatar.tsx';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { notDone } from '../lib/notDone.ts';
import { UsersRound, WifiOff } from 'lucide-react-native';
import { avatar, radius, space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { SHEET_PAD, SheetEnd, SheetHandle, SheetHeader, SheetMessage, SheetSkeleton, sheetLook } from './ui/SheetParts.tsx';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { getLikers, type LikeTargetType, type LikerUser } from '../services/engagementLikers.ts';
import { followUser, unfollowUser } from '../services/follows.ts';
import { primaryIdentityText, secondaryIdentityText, withoutHandleAsName } from '../lib/displayIdentity.ts';

// ── Liker row ─────────────────────────────────────────────────────────────────

interface LikerRowProps {
  user: LikerUser;
  onClose: () => void;
}

function LikerRow({ user, onClose }: LikerRowProps) {
  const [relationship, setRelationship] = useState<'following' | 'outgoing_pending' | 'friends' | 'none'>(
    user.isFollowing ? 'following' : user.isRequestSent ? 'outgoing_pending' : 'none',
  );
  const isFollowing = relationship === 'following';
  const connected = relationship === 'friends' || relationship === 'outgoing_pending';
  const [toggling, setToggling] = useState(false);
  const pending = useRef(false);

  async function handleToggle() {
    if (pending.current || connected) return;
    pending.current = true;
    setToggling(true);
    let failed = false;
    try {
      const { ok, data } = await (isFollowing ? unfollowUser(user.id) : followUser(user.id));
      if (!ok || !data || (data.userId !== undefined && data.userId !== user.id)) { failed = true; return; }
      if (data.friendRequest) {
        if (!isFollowing && data.following === false &&
            (data.status === 'outgoing_pending' || data.status === 'friends')) {
          setRelationship(data.status);
        }
      } else if (typeof data.following === 'boolean') {
        setRelationship(data.following ? 'following' : 'none');
      }
    } catch {
      failed = true; // without an acknowledgement, keep the last confirmed relationship
    } finally {
      pending.current = false;
      setToggling(false);
      if (failed) notDone(isFollowing ? 'unfollow this person' : 'follow this person');
    }
  }

  function handlePress() {
    if (!user.handle) return;
    // BUG CC/CD fix: defer navigation until after the sheet close animation.
    closeThenNavigate(onClose, `/u/${user.handle}`);
  }

  const identity = withoutHandleAsName({ displayName: user.isPrivate ? null : user.displayName, handle: user.handle });
  const name = primaryIdentityText(identity);
  const secondary = secondaryIdentityText(identity);
  const showsFollowsYou = user.followsYou && !isFollowing;
  // Only what the row shows: name, verified mark, handle and "Follows you".
  const profileLabel = [user.handle ? `Open ${name}'s profile` : name, user.verified ? 'Verified traveler' : null, secondary, showsFollowsYou ? 'Follows you' : null]
    .filter(Boolean).join(', ');
  const followLabel = relationship === 'friends' ? `Friends with ${name}`
    : relationship === 'outgoing_pending' ? `Request sent to ${name}`
    : isFollowing ? `Unfollow ${name}`
    : user.isPrivate ? `Request to connect with ${name}`
    : user.followsYou ? `Follow ${name} back` : `Follow ${name}`;

  return (
    // The row keeps its whole-row touch target and ripple, but is not itself an
    // accessibility element: a screen reader reaches Profile and Follow as two stops.
    <Pressable style={s.row} onPress={handlePress} android_ripple={{ color: brand.soft }} accessible={false}>
      <View
        style={s.identity}
        accessible
        accessibilityRole={user.handle ? 'button' : undefined}
        accessibilityLabel={profileLabel}
        accessibilityActions={user.handle ? [{ name: 'activate' }] : undefined}
        onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === 'activate') handlePress(); }}
      >
        <Avatar
          uri={user.isPrivate ? null : user.avatarUrl}
          name={name.replace(/^@/, '')}
          size={AVATAR_SIZE}
        />

        <View style={s.info}>
          <View style={s.nameRow}>
            <Text style={s.name} numberOfLines={1}>{name}</Text>
            {user.verified ? <VerifiedStamp size="sm" /> : null}
          </View>
          <View style={s.handleRow}>
            {secondary ? <Text style={s.handle} numberOfLines={1}>{secondary}</Text> : null}
            {showsFollowsYou && <Text style={s.followsYouText}>Follows you</Text>}
          </View>
        </View>
      </View>

      <Pressable
        style={({ pressed }) => [s.followBtn, (isFollowing || connected) && s.followingBtn, pressed && s.pressed]}
        onPress={handleToggle}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={followLabel}
        // Keep ownership of the touch so a second tap cannot open the row.
        accessibilityState={{ selected: Boolean(isFollowing || connected), busy: toggling, disabled: toggling || connected }}
      >
        {toggling ? (
          <ActivityIndicator
            size="small"
            color={isFollowing ? brand.ink : brand.paper}
          />
        ) : connected || isFollowing ? (
          <Text style={s.followingText}>
            {relationship === 'friends' ? 'Friends' : isFollowing ? 'Following' : 'Requested'}
          </Text>
        ) : (
          <Text style={s.followText}>
            {user.isPrivate ? 'Request' : user.followsYou ? 'Follow back' : 'Follow'}
          </Text>
        )}
      </Pressable>
    </Pressable>
  );
}

// ── Main sheet ────────────────────────────────────────────────────────────────

interface Props {
  visible: boolean;
  targetType: LikeTargetType;
  targetId: string;
  title?: string;
  reactionType?: string;
  /** Caller-provided count displayed in the sheet title (e.g. post.like_count).
   *  Omitting it shows just the title without a count. */
  initialTotal?: number;
  onClose: () => void;
  /** Over another sheet: closes both. A person's page would otherwise open behind that one. */
  onDismissBeforeNavigate?: () => void;
}

export function EngagementUserListSheet({
  visible,
  targetType,
  targetId,
  title,
  reactionType,
  initialTotal,
  onClose,
  onDismissBeforeNavigate,
}: Props) {
  const [users, setUsers] = useState<LikerUser[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);

  const { userId, sessionRevision } = useSession();
  const generation = useRef(0);

  const reset = useCallback(() => {
    setLoading(false);
    setLoadingMore(false);
    setUsers([]);
    setNextCursor(null);
    setHasMore(false);
    setError(false);
  }, []);

  const loadFirst = useCallback(async () => {
    if (!targetId || !visible) return;
    const request = ++generation.current;
    setLoading(true);
    setError(false);
    const page = await getLikers(targetType, targetId, { reactionType }).catch(() => null);
    if (request !== generation.current) return;
    if (page) {
      setUsers(page.users);
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
    } else {
      setError(true);
    }
    setLoading(false);
  }, [visible, targetType, targetId, reactionType]);

  useLayoutEffect(() => {
    reset();
    if (visible) void loadFirst();
    return () => { generation.current++; };
  }, [visible, loadFirst, reset, userId, sessionRevision]);

  const loadMore = useCallback(async () => {
    if (!visible || !hasMore || !nextCursor || loadingMore) return;
    const request = generation.current;
    setLoadingMore(true);
    const page = await getLikers(targetType, targetId, { reactionType, cursor: nextCursor }).catch(() => null);
    if (request !== generation.current) return;
    if (page) {
      setUsers((prev) => [...prev, ...page.users]);
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
    }
    setLoadingMore(false);
  }, [visible, hasMore, nextCursor, loadingMore, targetType, targetId, reactionType]);

  const displayTitle = title ?? (targetType === 'post_reaction' ? 'Reactions' : 'Likes');
  const titleWithCount =
    initialTotal !== undefined && initialTotal > 0
      ? `${displayTitle} · ${initialTotal}`
      : displayTitle;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable accessible={false} style={s.around} onPress={onClose} />
      <View style={[sheetLook.page, s.sheet]}>
        <SheetHandle />
        <SheetHeader title={titleWithCount} onClose={onClose} closeLabel="Close list" />

        {loading ? (
          <SheetSkeleton rows={5} face={AVATAR_SIZE} />
        ) : error ? (
          <SheetMessage icon={WifiOff} failed title="Couldn't load. Tap to retry." action={{ label: 'Retry', onPress: loadFirst }} />
        ) : users.length === 0 ? (
          <SheetMessage icon={UsersRound} title="No results yet." />
        ) : (
          <FlatList
            data={users}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => <LikerRow user={item} onClose={onDismissBeforeNavigate ?? onClose} />}
            style={s.scroll}
            contentContainerStyle={s.list}
            showsVerticalScrollIndicator={false}
            onEndReached={loadMore}
            onEndReachedThreshold={0.3}
            ListFooterComponent={
              loadingMore ? (
                <ActivityIndicator
                  size="small"
                  color={brand.ink}
                  style={{ paddingVertical: 12 }}
                />
              ) : null
            }
          />
        )}
        <SheetEnd />
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const AVATAR_SIZE = avatar.s56;

const s = StyleSheet.create({
  // Above the page and not behind it: the taps between them stay apart.
  around: { flex: 1, backgroundColor: 'rgba(20,20,22,0.56)', marginBottom: -28 },
  sheet: { maxHeight: '80%' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  list: { paddingBottom: space.md },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: SHEET_PAD, paddingVertical: 9 },
  // Avatar and name block, one stop for a screen reader.
  identity: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14 },
  info: { flex: 1, gap: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  name: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink, flexShrink: 1 },
  handleRow: { flexDirection: 'row', alignItems: 'center', columnGap: space.sm, flexWrap: 'wrap' },
  handle: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  followsYouText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.15, color: brand.ink },
  followBtn: { minHeight: 44, minWidth: 92, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg, borderRadius: radius.pill, backgroundColor: brand.ink },
  followingBtn: { backgroundColor: brand.soft },
  followText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  followingText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
});
