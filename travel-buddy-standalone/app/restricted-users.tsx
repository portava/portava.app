import React, { useCallback, useEffect, useState } from 'react';
import { View, FlatList, Alert } from 'react-native';
import { EyeOff } from 'lucide-react-native';
import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { AppHeader } from '../src/components/ui/AppHeader';
import { ErrorState } from '../src/components/ui/ErrorState';
import { EmptyState } from '../src/components/ui/EmptyState';
import { PeopleCount, PeopleSkeleton, PersonRow, RoundAction, peopleList } from '../src/components/profile/PersonRow.tsx';
import { getRestrictList, unrestrictUser, type RestrictedUser } from '../src/services/restrict';
import { primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity.ts';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse';

export default function RestrictedUsersScreen() {
  const [restricted, setRestricted] = useState<RestrictedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [unrestricting, setUnrestricting] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const navBarScrollHandler = useNavBarScrollHandler();

  // A failed read used to say "No restricted accounts", and a failed
  // Unrestrict left the row with no word: both now say what happened.
  const load = useCallback(async () => {
    setLoading(true);
    const res = await getRestrictList();
    if (res.ok && res.data) setRestricted(res.data);
    setLoadFailed(!res.ok);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function handleUnrestrict(userId: string) {
    setUnrestricting(userId);
    const res = await unrestrictUser(userId);
    setUnrestricting(null);
    if (res.ok) setRestricted((prev) => prev.filter((u) => u.id !== userId));
    else Alert.alert('Could not unrestrict', 'This account is still restricted. Please try again.');
  }

  return (
    <View style={peopleList.page}>
      <AppHeader variant="detail" title="Restricted Accounts" onBack={() => returnToPreviousScreen('/settings')} />
      {loading ? (
        <PeopleSkeleton label="Loading restricted accounts" rows={4} action />
      ) : loadFailed && restricted.length === 0 ? (
        <View style={peopleList.middle} testID="restricted-users-load-error">
          <ErrorState message="Your restricted accounts could not be loaded. Everyone you restricted is still restricted." onRetry={() => { void load(); }} />
        </View>
      ) : restricted.length === 0 ? (
        <View style={peopleList.middle}>
          <EmptyState icon={EyeOff} title="No restricted accounts" description="Restricting someone limits what they can see on your profile without blocking them." />
        </View>
      ) : (
        <FlatList
          data={restricted}
          keyExtractor={(item) => item.id}
          contentContainerStyle={peopleList.content}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListHeaderComponent={<PeopleCount>{restricted.length === 1 ? '1 account' : `${restricted.length} accounts`}</PeopleCount>}
          ListFooterComponent={<NavBarFiller />}
          renderItem={({ item }) => (
            <PersonRow
              avatarUrl={item.avatarUrl}
              initialsOf={primaryIdentityText(item, '')}
              name={primaryIdentityText(item, 'Unknown')}
              handle={handleUnderName(item)}
              action={<RoundAction label="Unrestrict" spoken={`Unrestrict ${primaryIdentityText(item, 'Unknown')}`} busy={unrestricting === item.id} onPress={() => { void handleUnrestrict(item.id); }} />}
            />
          )}
        />
      )}
    </View>
  );
}
