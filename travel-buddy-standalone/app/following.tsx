import React, { useCallback, useState, useEffect, useRef } from 'react';
import { View, FlatList } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { useSocialVersion } from '../src/hooks/useSocialVersion';
import { UserPlus } from 'lucide-react-native';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import { AppHeader } from '../src/components/ui/AppHeader';
import { EmptyState } from '../src/components/ui/EmptyState';
import { PeopleCount, PeopleError, PeopleSkeleton, PersonRow, peopleList } from '../src/components/profile/PersonRow.tsx';
import { OfficialBadge } from '../src/components/OfficialBadge';
import { useSession } from '../src/context/SessionContext';
import { identityHandle, primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity';
import { navigateToProfile } from '../src/lib/navigateToProfile';
import { getMyFollowing, getUserFollowing } from '../src/services/follows';
import type { FollowUser } from '../src/services/follows';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse';

/** The server reads the latest 200 and may leave some of them out, so near that number the rows are no count. */
const LIST_CAP = 150;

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
    <View style={peopleList.page}>
      <AppHeader variant="detail" title={title ? `${title}'s Following` : 'Following'} onBack={() => returnToPreviousScreen('/(tabs)/passport')} />
      {loading ? (
        <PeopleSkeleton label="Loading following" />
      ) : loadError ? (
        <View style={peopleList.middle}>
          <PeopleError testID="following-error" title="Following could not be loaded" again="Try loading following again" onRetry={() => void load()} />
        </View>
      ) : users.length === 0 ? (
        <View style={peopleList.middle}>
          <EmptyState icon={UserPlus} title="Not following anyone yet" description={userId ? 'People they follow will appear here.' : 'People you follow will appear here.'}
            primaryAction={userId ? undefined : { label: 'Find travelers', onPress: () => router.push('/discover' as never) }} />
        </View>
      ) : (
        <FlatList
          data={users}
          keyExtractor={(u, index) => u.id || 'unresolved-' + index}
          contentContainerStyle={peopleList.content}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListHeaderComponent={users.length < LIST_CAP ? <PeopleCount>{users.length === 1 ? '1 person' : `${users.length} people`}</PeopleCount> : null}
          ListFooterComponent={<NavBarFiller />}
          renderItem={({ item }) => {
            const handle = identityHandle({ handle: item.handle });
            const shown = primaryIdentityText(item, '');
            // Without a handle only the viewer's own row has a destination:
            // /u/<id> does nothing but look up the handle this row is missing.
            const opens = !!handle || (!!currentUserId && item.id === currentUserId);
            return (
              <PersonRow
                avatarUrl={item.avatarUrl}
                initialsOf={shown}
                name={shown || 'Unknown'}
                badge={item.isOfficial ? <OfficialBadge size="sm" /> : null}
                handle={handleUnderName(item)}
                onPress={opens ? () => navigateToProfile(handle ?? item.id, item.id, currentUserId) : undefined}
              />
            );
          }}
        />
      )}
    </View>
  );
}
