import React, { useCallback, useState, useEffect, useRef } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { useSocialVersion } from '../src/hooks/useSocialVersion';
import { UserPlus } from 'lucide-react-native';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import { AppHeader } from '../src/components/ui/AppHeader';
import { Avatar } from '../src/components/ui/Avatar';
import { OfficialBadge } from '../src/components/OfficialBadge';
import { color, space, radius, type as t } from '../src/theme/tokens';
import { useSession } from '../src/context/SessionContext';
import { identityHandle, primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity';
import { navigateToProfile } from '../src/lib/navigateToProfile';
import { getMyFollowing, getUserFollowing } from '../src/services/follows';
import type { FollowUser } from '../src/services/follows';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse';

export default function FollowingScreen() {
  const { userId, title } = useLocalSearchParams<{ userId?: string; title?: string }>();
  const scope = usePrivateSurfaceKey();
  return <FollowingList key={scope + ':' + (userId ?? '')} userId={userId} title={title}/>;
}

function FollowingList({userId,title}: {userId?: string;title?: string}) {
  const generation = useRef(0);
  const [users, setUsers] = useState<FollowUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const navBarScrollHandler = useNavBarScrollHandler();
  const { userId: currentUserId } = useSession();

  const load = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    try {
      const res = userId ? await getUserFollowing(userId) : await getMyFollowing();
      if (request !== generation.current) return;
      setUsers(res.ok && res.data ? res.data : []);
      setLoadError(!res.ok);
    } catch {
      if (request !== generation.current) return;
      setUsers([]); setLoadError(true);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [userId]);

  useFocusEffect(useCallback(() => { void load(); return () => { generation.current++; }; }, [load]));

  // Re-fetch whenever the social-version counter bumps (e.g. after onboarding
  // completes and the server-side @Portava auto-follow has been written), so
  // @Portava appears in the list without requiring a manual focus/refresh.
  // Only relevant to the viewer's own "following" list.
  const socialVersion = useSocialVersion();
  const versionMounted = useRef(false);
  useEffect(() => {
    if (userId) return;
    if (!versionMounted.current) { versionMounted.current = true; return; }
    void load();
  }, [socialVersion, load, userId]);

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <AppHeader variant="detail" title={title ? `${title}'s Following` : 'Following'} onBack={() => returnToPreviousScreen('/(tabs)/passport')} />
      {loading ? (
        <View style={s.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      ) : loadError ? (
        <View style={s.center} testID="following-error">
          <Text style={s.empty}>Following could not be loaded</Text>
          <Pressable onPress={() => void load()} accessibilityRole="button" accessibilityLabel="Try loading following again">
            <Text style={s.retry}>Try again</Text>
          </Pressable>
        </View>
      ) : users.length === 0 ? (
        <View style={s.center}>
          <UserPlus size={32} color={color.haze} />
          <Text style={s.empty}>Not following anyone yet</Text>
          <Text style={s.emptySub}>{userId ? 'People they follow will appear here.' : 'People you follow will appear here.'}</Text>
        </View>
      ) : (
        <FlatList
          data={users}
          keyExtractor={(u, index) => u.id || 'unresolved-' + index}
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
                    {item.isOfficial ? <OfficialBadge size="sm" /> : null}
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
  retry: { ...t.bodyStrong, color: color.signal, marginTop: space.sm },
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
  nameRow: { flexDirection: 'row', alignItems: 'center' },
  name: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  handle: { ...t.small, color: color.mute },
});
