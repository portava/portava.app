import React, { useCallback, useState, useRef } from 'react';
import { View, FlatList } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { Users } from 'lucide-react-native';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import { AppHeader } from '../src/components/ui/AppHeader';
import { EmptyState } from '../src/components/ui/EmptyState';
import { PeopleCount, PeopleError, PeopleSkeleton, PersonRow, peopleList } from '../src/components/profile/PersonRow.tsx';
import { OfficialBadge } from '../src/components/OfficialBadge';
import { useSession } from '../src/context/SessionContext';
import { identityHandle, primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity';
import { navigateToProfile } from '../src/lib/navigateToProfile';
import { getMyFollowers, getUserFollowers } from '../src/services/follows';
import type { FollowUser } from '../src/services/follows';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse';

/** The server reads the latest 200 and may leave some of them out, so near that number the rows are no count. */
const LIST_CAP = 150;

export default function FollowersScreen() {
  const { userId, title } = useLocalSearchParams<{ userId?: string; title?: string }>();
  const scope = usePrivateSurfaceKey();
  return <FollowersList key={scope + ':' + (userId ?? '')} userId={userId} title={title}/>;
}

function FollowersList({userId,title}: {userId?: string;title?: string}) {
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
      const res = userId ? await getUserFollowers(userId) : await getMyFollowers();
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

  return (
    <View style={peopleList.page}>
      <AppHeader variant="detail" title={title ? `${title}'s Followers` : 'Followers'} onBack={() => returnToPreviousScreen('/(tabs)/passport')} />
      {loading ? (
        <PeopleSkeleton label="Loading followers" />
      ) : loadError ? (
        <View style={peopleList.middle}>
          <PeopleError testID="followers-error" title="Followers could not be loaded" again="Try loading followers again" onRetry={() => void load()} />
        </View>
      ) : users.length === 0 ? (
        <View style={peopleList.middle}>
          <EmptyState icon={Users} title="No followers yet" description={userId ? 'People who follow them will appear here.' : 'People who follow you will appear here.'}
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
