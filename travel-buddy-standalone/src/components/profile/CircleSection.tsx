/**
 * CircleSection — shows mutual connections on other users' public profiles.
 * Renders: heading, stacked avatar chips, "N people you both know", "See all" link.
 * Returns null when viewer is unauthenticated, viewing own profile, or no mutuals.
 */
import React, { useState, useCallback } from 'react';
import { usePrivateFocusEffect } from '../../hooks/usePrivateSurfaceKey.ts';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Avatar } from '../ui/Avatar.tsx';
import { router } from 'expo-router';
import { Users } from 'lucide-react-native';
import { getMutualFollows, type MutualFollowUser } from '../../services/follows.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

const MAX_AVATARS = 5;

interface Props {
  targetUserId: string;
}

export function CircleSection({ targetUserId }: Props) {
  const { isAuthed, userId: viewerId } = useSession();
  const [mutuals, setMutuals] = useState<MutualFollowUser[]>([]);
  const [ready, setReady] = useState(false);

  usePrivateFocusEffect(useCallback(() => {
    if (!isAuthed || !targetUserId || viewerId === targetUserId) {
      return () => {};
    }
    let alive = true;
    getMutualFollows(targetUserId).then((result) => {
      if (!alive) return;
      setMutuals(result ?? []); // unread: the card is left out, as with no mutuals
      setReady(true);
    });
    return () => {
      alive = false;
      setMutuals([]);
      setReady(false);
    };
  }, [isAuthed, targetUserId, viewerId]));

  // Don't render anything until the fetch settles (avoids layout jump)
  if (!ready || !isAuthed || viewerId === targetUserId) return null;
  if (mutuals.length === 0) return null;

  const visibleAvatars = mutuals.slice(0, MAX_AVATARS);
  const count = mutuals.length;
  const countLabel =
    (count >= 20 ? tr('circle.twentyOrMoreYouBothKnow') : tr('circle.peopleYouBothKnow', { count })

);

  return (
    <View style={cs.section}>
      <View style={cs.headerRow}>
        <Users size={13} color={color.mute} strokeWidth={1.8} />
        <Text style={cs.heading}>{tr('circle.circle2')}</Text>
      </View>

      <View style={cs.contentRow}>
        {/* Stacked avatar chips */}
        <View style={cs.avatarStack}>
          {visibleAvatars.map((u, i) => (
            <View
              key={u.id}
              style={[cs.avatarWrap, i > 0 && { marginStart: -10 }, { zIndex: MAX_AVATARS - i }]}
            >
              <Avatar
                uri={u.avatarUrl}
                name={u.displayName ?? u.handle}
                size={32}
              />
            </View>
          ))}
        </View>

        {/* Label */}
        <Text style={cs.label} numberOfLines={2}>
          {countLabel}
        </Text>

        {/* See all */}
        <Pressable
          style={cs.seeAllBtn}
          onPress={() => router.push(`/mutual-connections/${targetUserId}` as any)}
          hitSlop={8}
          accessibilityLabel={tr('circle.seeAllMutualConnections')}
          accessibilityRole="button"
        >
          <Text style={cs.seeAllText}>{tr('circle.seeAll')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const cs = StyleSheet.create({
  section: {
    marginHorizontal: 16,
    marginBottom: 12,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: 8,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  heading: {
    fontSize: 10,
    fontWeight: '700',
    color: color.mute,
    letterSpacing: 1.2,
  },
  contentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  avatarStack: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
  },
  avatarWrap: {
    borderRadius: 16,
    borderWidth: 2,
    borderColor: color.paper,
  },
  label: {
    flex: 1,
    fontSize: 13,
    color: color.ink,
    fontWeight: '500',
    lineHeight: 17,
  },
  seeAllBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    flexShrink: 0,
  },
  seeAllText: {
    fontSize: 12,
    fontWeight: '600',
    color: color.signal,
  },
});
