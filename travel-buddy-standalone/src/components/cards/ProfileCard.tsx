/**
 * ProfileCard — a person in Find Travelers: a large face, a strong name, and one round button to follow or to ask.
 * `large` is the first of the people suggested, who gets the width of the page.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet, PixelRatio } from 'react-native';
import { AvatarImage } from '../ui/DisplayMediaImage.tsx';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import { FACE, RoundAction } from '../profile/PersonRow.tsx';
import { brand, displayText, voice } from '../../theme/brand.ts'; import { spokenValue } from '../../lib/spokenValue.ts'; import { handleUnderName } from '../../lib/displayIdentity.ts';
import { useWordGrowth } from '../../theme/textRoom.ts';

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
  /** The first of a list: a larger face and name, and the button as wide as the page. */
  large?: boolean;
}

const LARGE_FACE = 116;

export function ProfileCard({
  displayName, handle, avatarUrl, avatarPriority, trustScore, isVerified, bio,
  isFollowing, isPrivate, requestPending, onPress, onFollow, onRequest, large = false,
}: ProfileCardProps) {
  const beside = handleUnderName({ displayName, handle }); // null when the name shown already is the @handle
  const face = large ? LARGE_FACE : FACE;
  const wide = large && styles.wideAction, most = useWordGrowth()(displayName, large ? 34 : 19, 178);
  return (
    <View style={[styles.card, large && styles.cardLarge]}>
      <Pressable
        style={({ pressed }) => [styles.who, large && styles.whoLarge, pressed && styles.pressed]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${displayName}${beside ? ` ${beside}` : ''}`} accessibilityValue={spokenValue([isVerified && 'Verified', trustScore != null && `Trust score: ${trustScore}`].filter(Boolean).join(', '))}
      >
        <View>
          <AvatarImage
            uri={avatarUrl ?? undefined}
            user={{ displayName }}
            size={face}
            priority={avatarPriority}
            thumbnailWidth={PixelRatio.getPixelSizeForLayoutSize(face)}
            bg={brand.ink}
          />
          {large && isVerified ? <View style={styles.seal}><VerifiedStamp size="md" /></View> : null}
        </View>
        <View style={styles.info}>
          <View style={styles.nameRow}>
            <Text style={[styles.name, large && styles.nameLarge]} numberOfLines={2} maxFontSizeMultiplier={most}>{displayName}</Text>
            {isVerified && !large ? <VerifiedStamp size="sm" /> : null}
          </View>
          {beside ? (
            <Text style={styles.quiet} numberOfLines={1}>{beside}</Text>
          ) : null}
          {trustScore != null ? (
            <Text style={styles.quiet}>Trust score: {trustScore}</Text>
          ) : null}
        </View>
      </Pressable>
      {/* Private account: show Request / Pending instead of Follow / Following */}
      {isPrivate && !isFollowing ? (
        requestPending ? (
          <View style={[styles.pending, wide]}>
            <Text style={styles.pendingText}
              accessibilityLabel="Pending">
              Pending
            </Text>
          </View>
        ) : onRequest ? (
          <RoundAction tone={large ? 'orange' : 'ink'} label="Request" spoken="Request to follow" onPress={onRequest} style={wide} />
        ) : null
      ) : onFollow ? (
        /* Public account (or already following a private one): Follow / Following */
        <RoundAction tone={isFollowing ? 'soft' : large ? 'orange' : 'ink'} label={isFollowing ? 'Following' : 'Follow'} spoken={isFollowing ? 'Unfollow' : 'Follow'} onPress={onFollow} style={wide} />
      ) : null}
      {bio ? (
        <Text style={styles.bio} numberOfLines={2} onPress={onPress} accessibilityRole="button">{bio}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // With large letters the button goes under the name instead of squeezing it.
  card: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', minHeight: 88, columnGap: 14, rowGap: 12, paddingHorizontal: 20, paddingVertical: 12 },
  cardLarge: { rowGap: 18, paddingTop: 10, paddingBottom: 20 },
  who: { flexGrow: 1, flexShrink: 1, flexBasis: 176, minHeight: FACE, flexDirection: 'row', alignItems: 'center', gap: 14 },
  whoLarge: { flexBasis: '100%', gap: 18 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  info: { flex: 1, minWidth: 0, gap: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  name: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.ink, flexShrink: 1 },
  nameLarge: { ...displayText(34) },
  quiet: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  seal: { position: 'absolute', right: 0, bottom: 4, padding: 3, borderRadius: 16, backgroundColor: brand.paper },
  wideAction: { flexBasis: '100%', minHeight: 54, borderRadius: 27 },
  pending: { minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 23, paddingHorizontal: 19, paddingVertical: 10, backgroundColor: brand.soft },
  pendingText: { ...voice.button, fontSize: 15, color: brand.secondary },
  bio: { flexBasis: '100%', fontSize: 16, lineHeight: 22, letterSpacing: -0.3, color: brand.ink },
});
