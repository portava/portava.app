import React, { useCallback, useState } from 'react';
import { View, FlatList, Alert } from 'react-native';
import { useFocusEffect, router } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { UserCheck } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { ErrorState } from '../src/components/ui/ErrorState';
import { EmptyState } from '../src/components/ui/EmptyState';
import { PeopleCount, PeopleSkeleton, PersonRow, RoundAction, peopleList } from '../src/components/profile/PersonRow.tsx';
import { primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity.ts';
import {
  getMyFollowRequests,
  respondToFollowRequest,
} from '../src/services/follows';
import type { FollowRequest } from '../src/services/follows';
import { useNavBarScrollHandler, NavBarFiller } from '../src/hooks/useNavBarCollapse';

export default function FollowRequestsScreen() {
  const [requests, setRequests] = useState<FollowRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [responding, setResponding] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const navBarScrollHandler = useNavBarScrollHandler();

  const load = useCallback(async () => {
    setLoading(true);
    const res = await getMyFollowRequests();
    // A failed read used to empty the list and say "No pending requests", so
    // a private account's requests looked like they were not there.
    if (res.ok && res.data) setRequests(res.data);
    setLoadFailed(!res.ok);
    setLoading(false);
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  async function handleRespond(requester: FollowRequest, action: 'accept' | 'decline') {
    setResponding(requester.requestId);
    const res = await respondToFollowRequest(requester.requestId, action);
    // It may have been answered or withdrawn meanwhile, or the reply to an
    // earlier tap was lost: the list says what is still open.
    const open = res.ok ? null : await getMyFollowRequests();
    setResponding(null);
    if (!res.ok) {
      if (open?.ok && open.data) setRequests(open.data);
      if (open?.ok && open.data && !open.data.some((r) => r.requestId === requester.requestId)) {
        Alert.alert('No longer open', 'This request is not waiting for an answer any more.');
      } else {
        Alert.alert('There was a problem', `Could not ${action} request. Please try again.`);
      }
      return;
    }
    // Remove the handled request from the list
    setRequests((prev) => prev.filter((r) => r.requestId !== requester.requestId));
  }

  return (
    <View style={peopleList.page}>
      <AppHeader variant="detail" title="Follow Requests" onBack={() => returnToPreviousScreen('/(tabs)/passport')} />
      {loading ? (
        <PeopleSkeleton label="Loading follow requests" rows={3} />
      ) : loadFailed && requests.length === 0 ? (
        <View style={peopleList.middle} testID="follow-requests-load-error">
          <ErrorState message="Your follow requests could not be loaded." onRetry={() => { void load(); }} />
        </View>
      ) : requests.length === 0 ? (
        <View style={peopleList.middle}>
          <EmptyState icon={UserCheck} title="No pending requests" description="When someone requests to follow you, they'll appear here." />
        </View>
      ) : (
        <FlatList
          data={requests}
          keyExtractor={(r) => r.requestId}
          contentContainerStyle={peopleList.content}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListHeaderComponent={<PeopleCount>{requests.length === 1 ? '1 person is waiting for your answer' : `${requests.length} people are waiting for your answer`}</PeopleCount>}
          ListFooterComponent={<NavBarFiller />}
          renderItem={({ item }) => {
            const isResponding = responding === item.requestId;
            const who = primaryIdentityText(item, 'Unknown');
            return (
              <PersonRow
                avatarUrl={item.avatarUrl}
                initialsOf={primaryIdentityText(item, '')}
                name={who}
                handle={handleUnderName(item)}
                onPress={item.handle ? () => router.push(`/u/${item.handle}` as any) : undefined}
                actionBelow
                action={
                  <>
                    <RoundAction tone="orange" label="Accept" spoken={`Accept follow request from ${who}`} busy={isResponding}
                      onPress={() => { void handleRespond(item, 'accept'); }} style={{ flexGrow: 1 }} />
                    <RoundAction label="Decline" spoken={`Decline follow request from ${who}`} disabled={isResponding}
                      onPress={() => { void handleRespond(item, 'decline'); }} style={{ flexGrow: 1 }} />
                  </>
                }
              />
            );
          }}
        />
      )}
    </View>
  );
}
