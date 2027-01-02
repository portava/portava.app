/**
 * Saved people — the profiles I have saved (Save profile on /u/[username]).
 * TM-social, PLAT-F16.
 *
 * Reads GET /api/me/saves. The server has already dropped anyone in a block
 * relation with me (either direction) and fails closed when it cannot read the
 * block list; the client filters its own blocks context too, so a block made a
 * moment ago disappears without waiting for a refetch.
 *
 * States are true ones (DV-83): loading, "couldn't load" with a retry (never an
 * empty list), a real empty state, and the list. Unsave is reported when it
 * fails and the row stays.
 */
import React, { useCallback, useState } from 'react';
import { View, FlatList, Alert } from 'react-native';
import { useFocusEffect, router } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { Bookmark } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { PeopleCount, PeopleSkeleton, PersonRow, RoundAction, peopleList } from '../src/components/profile/PersonRow.tsx';
import { EmptyState } from '../src/components/ui/EmptyState';
import { ErrorState } from '../src/components/ui/ErrorState';
import { useBlockedIds } from '../src/context/BlockedIdsContext';
import { getMySavedProfiles, unsaveProfile, type SavedProfile } from '../src/services/saves';
import { primaryIdentityText } from '../src/lib/displayIdentity';
import { useNavBarScrollHandler, NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { errorCopy, UNCONFIRMED_CHANGE } from '../src/lib/errorCopy';

type Load = { state: 'loading' } | { state: 'error' } | { state: 'ok'; people: SavedProfile[] };

export default function SavedPeopleScreen() {
  const navBarScrollHandler = useNavBarScrollHandler();
  const { blockedIds, blockerIds } = useBlockedIds();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [removing, setRemoving] = useState<string | null>(null);

  const fetchPeople = useCallback(async () => {
    setLoad({ state: 'loading' });
    const res = await getMySavedProfiles();
    setLoad(res.ok && res.data ? { state: 'ok', people: res.data } : { state: 'error' });
  }, []);

  useFocusEffect(useCallback(() => { void fetchPeople(); }, [fetchPeople]));

  async function unsave(p: SavedProfile) {
    if (removing) return;
    setRemoving(p.id);
    const res = await unsaveProfile(p.id);
    setRemoving(null);
    if (res.ok) {
      setLoad((prev) => (prev.state === 'ok' ? { state: 'ok', people: prev.people.filter((x) => x.id !== p.id) } : prev));
    } else {
      Alert.alert('Could not remove', errorCopy(res.error, 'They are still in your saved people. Please try again.', UNCONFIRMED_CHANGE));
    }
  }

  const people = load.state === 'ok'
    ? load.people.filter((p) => !blockedIds.has(p.id) && !blockerIds.has(p.id))
    : [];

  return (
    <View style={peopleList.page}>
      <AppHeader variant="detail" title="Saved people" onBack={() => returnToPreviousScreen('/saved')} />
      {load.state === 'loading' ? (
        <PeopleSkeleton label="Loading saved people" testID="saved-people-loading" />
      ) : load.state === 'error' ? (
        <View style={peopleList.middle}><ErrorState message="We couldn't load your saved people." onRetry={() => { void fetchPeople(); }} /></View>
      ) : people.length === 0 ? (
        <View style={peopleList.middle}>
          <EmptyState
            icon={Bookmark}
            title="No saved people yet"
            description="Tap Save profile in the menu on someone's profile to keep them here."
          />
        </View>
      ) : (
        <FlatList
          data={people}
          keyExtractor={(p) => p.id}
          contentContainerStyle={peopleList.content}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListHeaderComponent={<PeopleCount>{people.length === 1 ? '1 person' : `${people.length} people`}</PeopleCount>}
          ListFooterComponent={<NavBarFiller />}
          renderItem={({ item }) => {
            const label = primaryIdentityText({ name: item.name, handle: item.handle });
            return (
              <PersonRow
                testID={`saved-person-${item.id}`}
                avatarUrl={item.avatarUrl}
                initialsOf={label.replace(/^@/, '')}
                name={label}
                handle={item.handle && label !== `@${item.handle}` ? `@${item.handle}` : null}
                onPress={() => router.push(`/u/${encodeURIComponent(item.handle || item.id)}` as never)}
                spoken={`Open ${label}'s profile`}
                spokenFacts={item.handle && label !== `@${item.handle}` ? `@${item.handle}` : ''}
                action={
                  <RoundAction
                    label="Remove"
                    spoken={`Remove ${label} from saved people`}
                    onPress={() => { void unsave(item); }}
                    busy={removing === item.id}
                    disabled={removing !== null}
                    testID={`saved-person-remove-${item.id}`}
                  />
                }
              />
            );
          }}
        />
      )}
    </View>
  );
}
