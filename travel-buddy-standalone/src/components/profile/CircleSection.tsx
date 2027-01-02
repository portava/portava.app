/**
 * CircleSection — shows mutual connections on other users' public profiles.
 * Renders: their faces, "N people you both know" set large, and the way to all of them.
 * Returns null when viewer is unauthenticated, viewing own profile, or no mutuals.
 */
import React, { useState, useCallback } from 'react';
import { usePrivateFocusEffect } from '../../hooks/usePrivateSurfaceKey.ts';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Avatar } from '../ui/Avatar.tsx';
import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { getMutualFollows, type MutualFollowUser } from '../../services/follows.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { brand, voice } from '../../theme/brand.ts'; import { primaryIdentityText } from '../../lib/displayIdentity.ts';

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
    count === 1
      ? '1 person you both know'
      : `${count >= 20 ? '20+' : count} people you both know`;

  return (
    <View style={cs.section}>
      {/* The faces, one over the edge of the next */}
      <View style={cs.faces}>
        {visibleAvatars.map((u, i) => (
          <View key={u.id} style={[cs.face, i > 0 && cs.over, { zIndex: MAX_AVATARS - i }]}>
            <Avatar
              uri={u.avatarUrl}
              name={primaryIdentityText(u, '')}
              size={52}
              style={cs.ground}
            />
          </View>
        ))}
      </View>
      <View style={cs.line}>
        <Text style={cs.label}>
          {countLabel}
        </Text>
        <Pressable
          style={({ pressed }) => [cs.seeAll, pressed && cs.pressed]}
          onPress={() => router.push(`/mutual-connections/${targetUserId}` as any)}
          hitSlop={4}
          accessibilityLabel="See all mutual connections"
          accessibilityRole="button"
        >
          <Text style={cs.seeAllText}>See all</Text>
          <ArrowRight size={18} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
      </View>
    </View>
  );
}

const cs = StyleSheet.create({
  section: { marginHorizontal: 20, paddingVertical: 14, gap: 12 },
  faces: { flexDirection: 'row', alignItems: 'center' },
  face: { borderRadius: 30, borderWidth: 3, borderColor: brand.paper },
  over: { marginLeft: -16 },
  ground: { backgroundColor: brand.tint },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 10 },
  label: { ...voice.card, color: brand.ink, flexGrow: 1, flexShrink: 1, flexBasis: 170 },
  seeAll: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 23, paddingHorizontal: 18, paddingVertical: 10, backgroundColor: brand.soft },
  seeAllText: { ...voice.button, fontSize: 15, color: brand.ink },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});
