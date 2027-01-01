import React from 'react';
import { Pressable, View, StyleSheet } from 'react-native';
import { Ban } from 'lucide-react-native';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';
import { brand } from '../../theme/brand.ts';
import { AvatarImage } from '../ui/DisplayMediaImage.tsx';
import { navigateToProfile } from '../../lib/navigateToProfile.ts';

interface Props {
  userId: string;
  handle: string | null | undefined;
  avatarUrl: string | null | undefined;
  size?: number;
  children?: React.ReactNode;
  disabled?: boolean;
  /** Pass the signed-in user's UUID so self-taps route to the own Passport tab. */
  currentUserId?: string | null;
  /** Inside a ring that opens the highlights: the picture alone, so that a tap on it reaches the ring. The name beside it still opens the profile. */
  inRing?: boolean;
}

export function UserAvatarButton({ userId, handle, avatarUrl, size = 40, children, disabled, currentUserId, inRing }: Props) {
  const { blockedIds, blockerIds, isLoading } = useBlockedIds();
  const isBlocked = blockedIds.has(userId) || blockerIds.has(userId);

  function handlePress() {
    if (disabled || isBlocked || !handle) return;
    // If the block list is still loading, navigate anyway — the block check
    // will be live on the profile screen itself.
    navigateToProfile(handle, userId, currentUserId);
  }

  if (isBlocked) {
    return (
      <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}>
        <Ban size={Math.round(size * 0.44)} color={brand.secondary} strokeWidth={2.2} />
      </View>
    );
  }

  if (inRing) return <>{children ?? <AvatarImage uri={avatarUrl} user={handle ? { handle } : undefined} size={size} />}</>;

  return (
    <Pressable accessibilityRole={handle && !disabled ? "button" : "image"} accessibilityLabel={handle ? `Profile, @${handle.replace(/^@/, '')}` : "Profile photo"} onPress={handlePress} disabled={disabled || !handle}>
      {children ?? (
        <AvatarImage
          uri={avatarUrl}
          user={handle ? { handle } : undefined}
          size={size}
        />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  avatar: {
    backgroundColor: brand.soft,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
