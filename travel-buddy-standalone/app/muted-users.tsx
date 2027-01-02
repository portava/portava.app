import React, { useCallback, useState } from 'react';
import { View, FlatList, Alert } from 'react-native';
import { useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { VolumeX } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { ErrorState } from '../src/components/ui/ErrorState';
import { EmptyState } from '../src/components/ui/EmptyState';
import { PeopleCount, PeopleSkeleton, PersonRow, RoundAction, peopleList } from '../src/components/profile/PersonRow.tsx';
import { getMuteList, unmuteUser } from '../src/services/mutes';
import type { MutedUser } from '../src/services/mutes'; import { forThisAccount } from '../src/services/forThisAccount.ts';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity.ts';

function muteTypeLabel(types: string[]): string {
  if (!types || types.length === 0) return '';
  if (types.includes('all')) return 'All activity muted';
  return `Muted: ${types.map((t) => t.replace(/_/g, ' ')).join(', ')}`;
}

export default function MutedUsersScreen() {
  const [users, setUsers] = useState<MutedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [unmuting, setUnmuting] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const navBarScrollHandler = useNavBarScrollHandler();

  const load = useCallback(async () => {
    setLoading(true);
    const res = await getMuteList();
    // A failed read used to empty the list and say "No muted accounts".
    if (res.ok && res.data) setUsers(res.data);
    setLoadFailed(!res.ok);
    setLoading(false);
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  function confirmUnmute(user: MutedUser) {
    Alert.alert(
      'Unmute user',
      `Unmute ${primaryIdentityText(user, 'this user')}? They will be able to reach you again based on your privacy settings.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Unmute',
          onPress: forThisAccount(async () => {
            setUnmuting(user.id);
            const res = await unmuteUser(user.id);
            setUnmuting(null);
            if (res.ok) {
              setUsers((prev) => prev.filter((u) => u.id !== user.id));
            } else {
              Alert.alert('There was a problem', errorCopy(res.error, 'Could not unmute user'));
            }
          }),
        },
      ],
    );
  }

  return (
    <View style={peopleList.page}>
      <AppHeader variant="detail" title="Muted accounts" onBack={() => returnToPreviousScreen('/settings')} />

      {loading ? (
        <PeopleSkeleton label="Loading muted accounts" rows={4} action />
      ) : loadFailed && users.length === 0 ? (
        <View style={peopleList.middle} testID="muted-users-load-error">
          <ErrorState message="Your muted accounts could not be loaded. Everyone you muted is still muted." onRetry={() => { void load(); }} />
        </View>
      ) : users.length === 0 ? (
        <View style={peopleList.middle}>
          <EmptyState icon={VolumeX} title="No muted accounts" description="Users you mute will appear here. Muting is private. They won't be notified." />
        </View>
      ) : (
        <FlatList
          data={users}
          keyExtractor={(u) => u.id}
          contentContainerStyle={peopleList.content}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListHeaderComponent={<PeopleCount>{users.length === 1 ? '1 account' : `${users.length} accounts`}</PeopleCount>}
          ListFooterComponent={<NavBarFiller />}
          renderItem={({ item }) => (
            <PersonRow
              avatarUrl={item.avatarUrl}
              initialsOf={primaryIdentityText(item, '')}
              name={primaryIdentityText(item, 'Unknown')}
              handle={handleUnderName(item)}
              note={item.muteTypes && item.muteTypes.length > 0 ? muteTypeLabel(item.muteTypes) : null}
              action={<RoundAction label="Unmute" spoken={`Unmute ${primaryIdentityText(item, 'Unknown')}`} busy={unmuting === item.id} onPress={() => confirmUnmute(item)} />}
            />
          )}
        />
      )}
    </View>
  );
}
