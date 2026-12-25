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
  Modal,
  Pressable,
  FlatList,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { Avatar } from './ui/Avatar.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { notDone } from '../lib/notDone.ts';
import { X } from 'lucide-react-native';
import { color, space, radius, type as t, shadow, avatar } from '../theme/tokens.ts';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { getLikers, type LikeTargetType, type LikerUser } from '../services/engagementLikers.ts';
import { followUser, unfollowUser } from '../services/follows.ts';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts'; import { isolate, ltrText, tr } from '../i18n/index.ts'; import { commaList } from '../lib/commaList.ts';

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

  const identity = { displayName: user.isPrivate ? null : user.displayName, handle: user.handle };
  const name = primaryIdentityText(identity);
  const secondary = secondaryIdentityText(identity);
  const showsFollowsYou = user.followsYou && !isFollowing;
  // Only what the row shows: name, verified mark, handle and "Follows you".
  const profileLabel = commaList([user.handle ? tr('gems.openProfileOf', { name }) : name, user.verified ? tr('gems.verifiedTraveler') : null, secondary, showsFollowsYou ? tr('gems.followsYou') : null]
    .filter((part): part is string => Boolean(part)));
  const followLabel = relationship === 'friends' ? tr('gems.friendsWith', { name })
    : relationship === 'outgoing_pending' ? tr('gems.requestSentTo', { name })
    : isFollowing ? tr('gems.unfollow', { name })
    : user.isPrivate ? tr('gems.requestToConnectWith', { name })
    : user.followsYou ? tr('gems.followBack', { name }) : tr('gems.follow', { name });

  return (
    // The row keeps its whole-row touch target and ripple, but is not itself an
    // accessibility element: a screen reader reaches Profile and Follow as two stops.
    <Pressable style={s.row} onPress={handlePress} android_ripple={{ color: color.haze }} accessible={false}>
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
            <Text style={s.name} numberOfLines={1}>{isolate(name)}</Text>
            {user.verified ? <VerifiedStamp size="sm" /> : null}
          </View>
          <View style={s.handleRow}>
            {secondary ? <Text style={s.handle} numberOfLines={1}>{ltrText(secondary)}</Text> : null}
            {showsFollowsYou && (
              <View style={s.followsYouBadge}>
                <Text style={s.followsYouText}>{tr('gems.followsYou')}</Text>
              </View>
            )}
          </View>
        </View>
      </View>

      <Pressable
        style={[s.followBtn, (isFollowing || connected) && s.followingBtn]}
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
            color={isFollowing ? color.mute : color.onInk}
          />
        ) : connected || isFollowing ? (
          <Text style={s.followingText}>
            {relationship === 'friends' ? tr('common.friends') : isFollowing ? tr('common.following') : tr('gems.requested')}
          </Text>
        ) : (
          <Text style={s.followText}>
            {user.isPrivate ? tr('gems.request') : user.followsYou ? tr('common.followBack') : tr('common.follow')}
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
  const insets = useSafeAreaInsets();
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

  const displayTitle = title ?? (targetType === 'post_reaction' ? tr('gems.reactionsTitle') : tr('gems.likes'));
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
      <Pressable accessible={false} style={s.backdrop} onPress={onClose} />
      <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        <View style={s.grab} />

        <View style={s.head}>
          <Text style={s.title}>{titleWithCount}</Text>
          <Pressable onPress={onClose} hitSlop={8} style={s.closeBtn} accessibilityRole="button" accessibilityLabel={tr('gems.closeList')}>
            <X size={18} color={color.ink} />
          </Pressable>
        </View>

        {loading ? (
          <View style={s.center}>
            <ActivityIndicator size="small" color={color.signal} />
          </View>
        ) : error ? (
          <View style={s.center}>
            <Text style={s.emptyText}>{tr('gems.couldntLoadTapRetry')}</Text>
            <Pressable style={s.retryBtn} onPress={loadFirst}>
              <Text style={s.retryText}>{tr('common.retry')}</Text>
            </Pressable>
          </View>
        ) : users.length === 0 ? (
          <View style={s.center}>
            <Text style={s.emptyText}>{tr('gems.noResultsYet')}</Text>
          </View>
        ) : (
          <FlatList
            data={users}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => <LikerRow user={item} onClose={onDismissBeforeNavigate ?? onClose} />}
            contentContainerStyle={s.list}
            showsVerticalScrollIndicator={false}
            onEndReached={loadMore}
            onEndReachedThreshold={0.3}
            ListFooterComponent={
              loadingMore ? (
                <ActivityIndicator
                  size="small"
                  color={color.signal}
                  style={{ paddingVertical: 12 }}
                />
              ) : null
            }
          />
        )}
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const AVATAR_SIZE = 42;

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(17,17,15,0.4)',
  },
  sheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '72%',
    ...shadow.float,
  },
  grab: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
    marginTop: 10,
    marginBottom: 4,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  title: {
    flex: 1,
    ...t.heading,
    color: color.ink,
    fontSize: 16,
  },
  closeBtn: {
    width: avatar.s32, height: avatar.s32,
    borderRadius: avatar.s32 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
  },
  center: {
    padding: space.xxl,
    alignItems: 'center',
    gap: space.md,
  },
  emptyText: {
    ...t.body,
    color: color.mute,
    textAlign: 'center',
  },
  retryBtn: {
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    backgroundColor: color.signalStrong,
    borderRadius: radius.pill,
  },
  retryText: {
    ...t.bodyStrong,
    color: color.onInk,
    fontSize: 14,
  },
  list: {
    paddingTop: space.sm,
    paddingBottom: space.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    gap: space.md,
  },
  // Avatar and name block: same spacing the row gave them, so the layout is unchanged.
  identity: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  nameRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 3 },
  info: {
    flex: 1,
    gap: 2,
  },
  name: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 14,
  },
  handleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  handle: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
  },
  followsYouBadge: {
    backgroundColor: color.haze,
    borderRadius: radius.pill,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  followsYouText: {
    fontSize: 10,
    fontWeight: '600',
    color: color.muteStrong,
  },
  followBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: color.signalStrong,
    minWidth: 82,
    alignItems: 'center',
    justifyContent: 'center',
  },
  followingBtn: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: color.haze,
  },
  followText: {
    ...t.bodyStrong,
    color: color.onInk,
    fontSize: 13,
  },
  followingText: {
    ...t.bodyStrong,
    color: color.mute,
    fontSize: 13,
  },
});
