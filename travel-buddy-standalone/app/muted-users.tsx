import React, { useCallback, useState } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet,
  ActivityIndicator, Alert,
} from 'react-native';
import { useFocusEffect, router } from 'expo-router';
import { VolumeX } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { ErrorState } from '../src/components/ui/ErrorState';
import { Avatar } from '../src/components/ui/Avatar';
import { color, space, radius, type as t } from '../src/theme/tokens';
import { getMuteList, unmuteUser } from '../src/services/mutes';
import type { MutedUser } from '../src/services/mutes'; import { forThisAccount } from '../src/services/forThisAccount.ts';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { codeText, ltrText, tr } from '../src/i18n/index.ts'; import { commaList } from '../src/lib/profile/factLine.ts';

function muteTypeLabel(types: string[]): string {
  if (!types || types.length === 0) return '';
  if (types.includes('all')) return tr('profile.allActivityMuted');
  return commaList(types.map((type) => MUTE_TYPES[type] ?? codeText(type)));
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
      tr('profile.unmuteUser'),
      tr('profile.unmuteTheyWillAbleReachAgainBased', { name: user.name ?? user.handle ?? tr('profile.thisUser') }),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.unmute'),
          onPress: forThisAccount(async () => {
            setUnmuting(user.id);
            const res = await unmuteUser(user.id);
            setUnmuting(null);
            if (res.ok) {
              setUsers((prev) => prev.filter((u) => u.id !== user.id));
            } else {
              Alert.alert(tr('common.error'), errorCopy(res.error, tr('profile.couldNotUnmuteUser')));
            }
          }),
        },
      ],
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <AppHeader variant="detail" title={tr('profile.mutedAccounts')} onBack={router.back} />

      {loading ? (
        <View style={s.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      ) : loadFailed && users.length === 0 ? (
        <View style={s.center} testID="muted-users-load-error">
          <ErrorState message={tr('profile.yourMutedAccountsCouldNotLoadedEveryone')} onRetry={() => { void load(); }} />
        </View>
      ) : users.length === 0 ? (
        <View style={s.center}>
          <VolumeX size={32} color={color.haze} />
          <Text style={s.empty}>{tr('profile.noMutedAccounts')}</Text>
          <Text style={s.emptySub}>
            {tr('profile.usersMuteWillAppearHereMutingPrivate')}
          </Text>
        </View>
      ) : (
        <FlatList
          data={users}
          keyExtractor={(u) => u.id}
          contentContainerStyle={{ padding: space.lg, gap: space.sm }}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
          renderItem={({ item }) => (
            <View style={s.row}>
              <Avatar
                uri={item.avatarUrl}
                name={item.name ?? item.handle}
                size={44}
              />
              <View style={s.info}>
                <Text style={s.name} numberOfLines={1}>
                  {item.name ?? item.handle ?? tr('common.unknown')}
                </Text>
                {item.handle ? (
                  <Text style={s.handle} numberOfLines={1}>{ltrText(`@${item.handle}`)}</Text>
                ) : null}
                {item.muteTypes && item.muteTypes.length > 0 ? (
                  <Text style={s.muteType} numberOfLines={1}>
                    {muteTypeLabel(item.muteTypes)}
                  </Text>
                ) : null}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr('common.unmute')}
                accessibilityState={{ busy: Boolean(unmuting === item.id) }}
                style={s.unmuteBtn}
                onPress={() => confirmUnmute(item)}
                disabled={unmuting === item.id}
                hitSlop={8}
              >
                {unmuting === item.id ? (
                  <ActivityIndicator size="small" color={color.mute} />
                ) : (
                  <Text style={s.unmuteBtnText}>{tr('common.unmute')}</Text>
                )}
              </Pressable>
            </View>
          )}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  center: {
    flex: 1, alignItems: 'center', justifyContent: 'center',
    gap: space.md, paddingHorizontal: space.xl,
  },
  empty: { ...t.bodyStrong, fontSize: 16, color: color.ink, textAlign: 'center' },
  emptySub: { fontSize: 13, color: color.mute, textAlign: 'center' },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
  },
  info: { flex: 1, gap: 2 },
  name: { ...t.bodyStrong, fontSize: 14, color: color.ink },
  handle: { fontSize: 12, color: color.mute, fontFamily: 'Courier' },
  muteType: { fontSize: 11, color: color.faint, marginTop: 1 },
  unmuteBtn: {
    paddingHorizontal: space.md, paddingVertical: 7,
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised, minWidth: 68, alignItems: 'center',
  },
  unmuteBtnText: { ...t.bodyStrong, fontSize: 13, color: color.mute },
});

/** What the server knows to mute (api-server routes/mutes.ts). */
const MUTE_TYPES: Record<string, string> = {
  messages: tr('profile.muteMessages'),
  posts: tr('profile.mutePosts'),
  event_invites: tr('profile.muteEventInvites'),
  circle_invites: tr('profile.muteCircleInvites'),
  trip_invites: tr('profile.muteTripInvites'),
};
