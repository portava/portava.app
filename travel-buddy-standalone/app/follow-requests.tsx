import React, { useCallback, useState } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet,
  ActivityIndicator, Alert,
} from 'react-native';
import { useFocusEffect, router } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { UserCheck } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { ErrorState } from '../src/components/ui/ErrorState';
import { Avatar } from '../src/components/ui/Avatar';
import { color, space, radius, type as t } from '../src/theme/tokens'; import { primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity.ts';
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
        Alert.alert('Error', `Could not ${action} request. Please try again.`);
      }
      return;
    }
    // Remove the handled request from the list
    setRequests((prev) => prev.filter((r) => r.requestId !== requester.requestId));
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <AppHeader variant="detail" title="Follow Requests" onBack={() => returnToPreviousScreen('/(tabs)/passport')} />
      {loading ? (
        <View style={s.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      ) : loadFailed && requests.length === 0 ? (
        <View style={s.center} testID="follow-requests-load-error">
          <ErrorState message="Your follow requests could not be loaded." onRetry={() => { void load(); }} />
        </View>
      ) : requests.length === 0 ? (
        <View style={s.center}>
          <UserCheck size={32} color={color.haze} />
          <Text style={s.empty}>No pending requests</Text>
          <Text style={s.emptySub}>When someone requests to follow you, they'll appear here.</Text>
        </View>
      ) : (
        <FlatList
          data={requests}
          keyExtractor={(r) => r.requestId}
          contentContainerStyle={{ padding: space.lg, gap: space.sm }}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
          renderItem={({ item }) => {
            const isResponding = responding === item.requestId;
            return (
              <View style={s.row}>
                <Pressable accessibilityRole={item.handle ? 'button' : undefined}
                  style={s.userInfo}
                  onPress={() => {
                    if (item.handle) router.push(`/u/${item.handle}` as any);
                  }}
                >
                  <Avatar
                    uri={item.avatarUrl}
                    name={primaryIdentityText(item, '')}
                    size={44}
                    style={s.avatarBox}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={s.name} numberOfLines={1}>
                      {primaryIdentityText(item, 'Unknown')}
                    </Text>
                    {handleUnderName(item) ? (
                      <Text style={s.handle} numberOfLines={1}>{handleUnderName(item)}</Text>
                    ) : null}
                  </View>
                </Pressable>
                <View style={s.actions}>
                  <Pressable accessibilityRole="button" accessibilityState={{ busy: isResponding }}
                    style={[s.btn, s.acceptBtn, isResponding && s.btnDisabled]}
                    onPress={() => handleRespond(item, 'accept')}
                    disabled={isResponding}
                    accessibilityLabel={`Accept follow request from ${primaryIdentityText(item, 'Unknown')}`}
                  >
                    {isResponding ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : (
                      <Text style={s.acceptText}>Accept</Text>
                    )}
                  </Pressable>
                  <Pressable accessibilityRole="button"
                    style={[s.btn, s.declineBtn, isResponding && s.btnDisabled]}
                    onPress={() => handleRespond(item, 'decline')}
                    disabled={isResponding}
                    accessibilityLabel={`Decline follow request from ${primaryIdentityText(item, 'Unknown')}`}
                  >
                    <Text style={s.declineText}>Decline</Text>
                  </Pressable>
                </View>
              </View>
            );
          }}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm, paddingHorizontal: space.xl },
  empty: { ...t.body, color: color.mute, fontWeight: '600', textAlign: 'center' },
  emptySub: { ...t.small, color: color.mute, textAlign: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: space.md,
  },
  userInfo: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minWidth: 0,
  },
  // Sizing/shape now come from <Avatar size>; this carries layout only.
  avatarBox: { flexShrink: 0 },
  name: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  handle: { ...t.small, color: color.mute },
  actions: {
    flexDirection: 'row',
    gap: space.xs,
    flexShrink: 0,
  },
  btn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 68,
  },
  btnDisabled: { opacity: 0.5 },
  acceptBtn: { backgroundColor: color.signal },
  declineBtn: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: color.haze,
  },
  acceptText: { ...t.small, color: '#fff', fontWeight: '600' },
  declineText: { ...t.small, color: color.mute, fontWeight: '600' },
});
