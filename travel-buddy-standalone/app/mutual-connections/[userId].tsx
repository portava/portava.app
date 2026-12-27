import React, { useCallback, useRef, useState } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Users } from 'lucide-react-native';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { Avatar } from '../../src/components/ui/Avatar';
import { ErrorState } from '../../src/components/ui/ErrorState';
import { color, space, radius, type as t } from '../../src/theme/tokens';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { useSession } from '../../src/context/SessionContext';
import { identityHandle, primaryIdentityText, handleUnderName } from '../../src/lib/displayIdentity';
import { navigateToProfile } from '../../src/lib/navigateToProfile';
import { getMutualFollows, type MutualFollowUser } from '../../src/services/follows';
import { VerifiedStamp } from '../../src/components/ui/VerifiedStamp';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse';

export default function MutualConnectionsScreen() {
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const scope = usePrivateSurfaceKey();
  const { userId: currentUserId } = useSession();
  return <MutualList key={JSON.stringify([scope, currentUserId, userId])}
    userId={userId} currentUserId={currentUserId} />;
}

function MutualList({ userId, currentUserId }: { userId?: string; currentUserId?: string | null }) {
  const [users, setUsers] = useState<MutualFollowUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const generation = useRef(0);
  const navBarScrollHandler = useNavBarScrollHandler();

  const load = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    const result = userId && currentUserId ? await getMutualFollows(userId) : [];
    if (request !== generation.current) return;
    setUsers(result ?? []);
    setLoadFailed(result === null);
    setLoading(false);
  }, [userId, currentUserId]);

  usePrivateFocusEffect(useCallback(() => {
    void load();
    return () => {
      generation.current++;
      setUsers([]);
      setLoading(true);
    };
  }, [load]));

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <AppHeader variant="detail" title="Mutual Connections" onBack={() => returnToPreviousScreen('/')} />
      {loading ? (
        <View style={s.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      ) : loadFailed ? (
        <View style={s.center}>
          <ErrorState message="Your mutual connections could not be loaded." onRetry={() => { void load(); }} />
        </View>
      ) : users.length === 0 ? (
        <View style={s.center}>
          <Users size={32} color={color.haze} />
          <Text style={s.empty}>No mutual connections</Text>
          <Text style={s.emptySub}>People you both follow will appear here.</Text>
        </View>
      ) : (
        <FlatList
          data={users}
          keyExtractor={(u) => u.id}
          contentContainerStyle={{ padding: space.lg, gap: space.sm }}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
          renderItem={({ item }) => {
            const handle = identityHandle({ handle: item.handle });
            const shown = primaryIdentityText(item, ''), beside = handleUnderName(item);
            const content = (
              <>
                <Avatar
                  uri={item.avatarUrl}
                  name={shown}
                  size={44}
                  style={s.avatarBox}
                />
                <View style={{ flex: 1 }}>
                  <View style={s.nameRow}>
                    <Text style={s.name} numberOfLines={1}>
                      {shown || 'Unknown'}
                    </Text>
                    {item.verified ? <VerifiedStamp size="sm" /> : null}
                  </View>
                  {beside ? (
                    <Text style={s.handle} numberOfLines={1}>{beside}</Text>
                  ) : null}
                </View>
              </>
            );
            // Without a handle only the viewer's own row has a destination:
            // /u/<id> does nothing but look up the handle this row is missing.
            if (!handle && !(currentUserId && item.id === currentUserId)) {
              return <View style={s.row} accessible>{content}</View>;
            }
            return (
              <Pressable
                style={s.row}
                onPress={() => navigateToProfile(handle ?? item.id, item.id, currentUserId)}
                accessibilityRole="button"
              >
                {content}
              </Pressable>
            );
          }}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm },
  empty: { ...t.body, color: color.mute, fontWeight: '600' },
  emptySub: { ...t.small, color: color.faint },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: space.md,
  },
  // Sizing/shape now come from <Avatar size>; this carries layout only.
  avatarBox: { flexShrink: 0 },
  nameRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 3 },
  name: { ...t.bodyStrong, color: color.ink, fontSize: 14, flexShrink: 1 },
  handle: { ...t.small, color: color.mute },
});
