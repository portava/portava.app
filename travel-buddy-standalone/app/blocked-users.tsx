import React, { useCallback, useState } from 'react';
import { View, FlatList, Alert } from 'react-native';
import { useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { ShieldOff } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { ErrorState } from '../src/components/ui/ErrorState';
import { EmptyState } from '../src/components/ui/EmptyState';
import { PeopleCount, PeopleSkeleton, PersonRow, RoundAction, peopleList } from '../src/components/profile/PersonRow.tsx';
import { getBlockList, unblockUser } from '../src/services/blocks';
import type { BlockedUser } from '../src/services/blocks'; import { forThisAccount } from '../src/services/forThisAccount.ts';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity.ts';

export default function BlockedUsersScreen() {
  const [users, setUsers] = useState<BlockedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [unblocking, setUnblocking] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const navBarScrollHandler = useNavBarScrollHandler();

  const load = useCallback(async () => {
    setLoading(true);
    const res = await getBlockList();
    // A failed read used to say "No blocked accounts", which reads as if your
    // blocks were gone. They are not: the list just did not load.
    if (res.ok && res.data) setUsers(res.data);
    setLoadFailed(!res.ok);
    setLoading(false);
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  function confirmUnblock(user: BlockedUser) {
    Alert.alert(
      'Unblock user',
      `Unblock ${primaryIdentityText(user, 'this user')}? They will be able to follow you and send messages again.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Unblock',
          onPress: forThisAccount(async () => {
            setUnblocking(user.id);
            const res = await unblockUser(user.id);
            setUnblocking(null);
            if (res.ok) {
              setUsers((prev) => prev.filter((u) => u.id !== user.id));
            } else {
              Alert.alert('There was a problem', errorCopy(res.error, 'Could not unblock user'));
            }
          }),
        },
      ],
    );
  }

  return (
    <View style={peopleList.page}>
      <AppHeader variant="detail" title="Blocked accounts" onBack={() => returnToPreviousScreen('/settings')} />
      {loading ? (
        <PeopleSkeleton label="Loading blocked accounts" rows={4} action />
      ) : loadFailed && users.length === 0 ? (
        <View style={peopleList.middle} testID="blocked-users-load-error">
          <ErrorState message="Your blocked accounts could not be loaded. Everyone you blocked is still blocked." onRetry={() => { void load(); }} />
        </View>
      ) : users.length === 0 ? (
        <View style={peopleList.middle}>
          <EmptyState icon={ShieldOff} title="No blocked accounts" description="Users you block will appear here." />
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
              action={<RoundAction label="Unblock" spoken={`Unblock ${primaryIdentityText(item, 'Unknown')}`} busy={unblocking === item.id} onPress={() => confirmUnblock(item)} />}
            />
          )}
        />
      )}
    </View>
  );
}
