import React, { useCallback, useRef, useState } from 'react';
import { View, FlatList } from 'react-native';
import { useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Users } from 'lucide-react-native';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { EmptyState } from '../../src/components/ui/EmptyState';
import { PeopleCount, PeopleSkeleton, PersonRow, peopleList } from '../../src/components/profile/PersonRow.tsx';
import { ErrorState } from '../../src/components/ui/ErrorState';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { useSession } from '../../src/context/SessionContext';
import { identityHandle, primaryIdentityText, handleUnderName } from '../../src/lib/displayIdentity';
import { navigateToProfile } from '../../src/lib/navigateToProfile';
import { getMutualFollows, type MutualFollowUser } from '../../src/services/follows';
import { VerifiedStamp } from '../../src/components/ui/VerifiedStamp';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse';

/** The list holds 20 people at most (getMutualFollows), so a full one is no count. */
const LIST_CAP = 20;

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
    <View style={peopleList.page}>
      <AppHeader variant="detail" title="Mutual Connections" onBack={() => returnToPreviousScreen('/')} />
      {loading ? (
        <PeopleSkeleton label="Loading mutual connections" rows={4} />
      ) : loadFailed ? (
        <View style={peopleList.middle}>
          <ErrorState message="Your mutual connections could not be loaded." onRetry={() => { void load(); }} />
        </View>
      ) : users.length === 0 ? (
        <View style={peopleList.middle}>
          <EmptyState icon={Users} title="No mutual connections" description="People you both follow will appear here." />
        </View>
      ) : (
        <FlatList
          data={users}
          keyExtractor={(u) => u.id}
          contentContainerStyle={peopleList.content}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListHeaderComponent={users.length < LIST_CAP ? <PeopleCount>{users.length === 1 ? '1 person you both follow' : `${users.length} people you both follow`}</PeopleCount> : null}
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
                badge={item.verified ? <VerifiedStamp size="sm" /> : null}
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
