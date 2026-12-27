/**
 * ProfileCard — shared card for user/buddy profile surfaces.
 * Avatar, display name, handle, trust score, follow button.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet, PixelRatio } from 'react-native';
import { ShieldCheck } from 'lucide-react-native';
import { AvatarImage } from '../ui/DisplayMediaImage.tsx';
import { color, space, radius, shadow, typography, layout } from '../../theme/tokens.ts'; import { spokenValue } from '../../lib/spokenValue.ts'; import { handleUnderName } from '../../lib/displayIdentity.ts';

export interface ProfileCardProps {
  id: string;
  displayName: string;
  handle?: string | null;
  avatarUrl?: string | null;
  avatarPriority?: 'high' | 'normal';
  trustScore?: number | null;
  isVerified?: boolean;
  bio?: string | null;
  isFollowing?: boolean;
  /** True when this account is private — shows Request/Pending instead of Follow/Following */
  isPrivate?: boolean;
  /** True when the viewer has already sent a follow request (pending approval) */
  requestPending?: boolean;
  onPress: () => void;
  onFollow?: () => void;
  /** Called when the viewer taps "Request" on a private account */
  onRequest?: () => void;
}

export function ProfileCard({
  displayName, handle, avatarUrl, avatarPriority, trustScore, isVerified, bio,
  isFollowing, isPrivate, requestPending, onPress, onFollow, onRequest,
}: ProfileCardProps) {
  const beside = handleUnderName({ displayName, handle }); // null when the name shown already is the @handle
  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
        <Pressable
          style={({ pressed }) => [styles.topRow, { flex: 1 }, pressed && { opacity: layout.pressedOpacity }]}
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={`${displayName}${beside ? ` ${beside}` : ''}`} accessibilityValue={spokenValue([isVerified && 'Verified', trustScore != null && `Trust score: ${trustScore}`].filter(Boolean).join(', '))}
        >
          <AvatarImage
            uri={avatarUrl ?? undefined}
            user={{ displayName }}
            size={52}
            priority={avatarPriority}
            thumbnailWidth={PixelRatio.getPixelSizeForLayoutSize(52)}
            style={styles.avatar}
          />
          <View style={styles.info}>
            <View style={styles.nameRow}>
              <Text style={styles.name} numberOfLines={1}>{displayName}</Text>
              {isVerified ? (
                <ShieldCheck size={14} color={color.success} />
              ) : null}
            </View>
            {beside ? (
              <Text style={styles.handle} numberOfLines={1}>{beside}</Text>
            ) : null}
            {trustScore != null ? (
              <Text style={styles.trust}>Trust score: {trustScore}</Text>
            ) : null}
          </View>
        </Pressable>
        {/* Private account: show Request / Pending instead of Follow / Following */}
        {isPrivate && !isFollowing ? (
          requestPending ? (
            <View style={[styles.followBtn, styles.followBtnActive]}>
              <Text style={[styles.followBtnText, styles.followBtnTextActive]}
                accessibilityLabel="Pending">
                Pending
              </Text>
            </View>
          ) : onRequest ? (
            <Pressable
              style={({ pressed }) => [styles.followBtn, pressed && { opacity: 0.7 }]}
              onPress={() => { onRequest(); }}
              accessibilityRole="button"
              accessibilityLabel="Request to follow"
            >
              <Text style={styles.followBtnText}>Request</Text>
            </Pressable>
          ) : null
        ) : onFollow ? (
          /* Public account (or already following a private one): Follow / Following */
          <Pressable
            style={({ pressed }) => [styles.followBtn, isFollowing && styles.followBtnActive, pressed && { opacity: 0.7 }]}
            onPress={() => { onFollow(); }}
            accessibilityRole="button"
            accessibilityLabel={isFollowing ? 'Unfollow' : 'Follow'}
          >
            <Text style={[styles.followBtnText, isFollowing && styles.followBtnTextActive]}>
              {isFollowing ? 'Following' : 'Follow'}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {bio ? (
        <Text style={styles.bio} numberOfLines={2} onPress={onPress} accessibilityRole="button">{bio}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    ...shadow.card,
    padding: space.md,
    marginBottom: space.sm,
    gap: space.sm,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  avatar: {
    borderRadius: 26,
  },
  info: {
    flex: 1,
    gap: 2,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  name: {
    ...typography.cardTitle,
    color: color.ink,
    flex: 1,
  },
  handle: {
    ...typography.caption,
    color: color.mute,
  },
  trust: {
    ...typography.metadata,
    color: color.deep,
  },
  followBtn: {
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: color.ink,
    paddingHorizontal: space.md,
    paddingVertical: 5,
    flexShrink: 0,
  },
  followBtnActive: {
    borderColor: color.haze,
    backgroundColor: color.haze,
  },
  followBtnText: {
    ...typography.button,
    color: color.ink,
    fontSize: 12,
  },
  followBtnTextActive: {
    color: color.mute,
  },
  bio: {
    ...typography.caption,
    color: color.mute,
  },
});
