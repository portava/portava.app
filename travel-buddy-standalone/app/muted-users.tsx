import React, { useCallback, useState } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet,
  ActivityIndicator, Alert,
} from 'react-native';
import { useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { VolumeX } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { ErrorState } from '../src/components/ui/ErrorState';
import { Avatar } from '../src/components/ui/Avatar';
import { color, space, radius, type as t } from '../src/theme/tokens';
import { getMuteList, unmuteUser } from '../src/services/mutes';
import type { MutedUser } from '../src/services/mutes'; import { forThisAccount } from '../src/services/forThisAccount.ts';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity.ts';

function muteTypeLabel(types: string[]): string {
  if (!types || types.length === 0) return '';
  if (types.includes('all')) return 'All activity muted';
  return types.map((t) => t.replace(/_/g, ' ')).join(', ');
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
              Alert.alert('Error', errorCopy(res.error, 'Could not unmute user'));
            }
          }),
        },
      ],
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <AppHeader variant="detail" title="Muted accounts" onBack={() => returnToPreviousScreen('/settings')} />

      {loading ? (
        <View style={s.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      ) : loadFailed && users.length === 0 ? (
        <View style={s.center} testID="muted-users-load-error">
          <ErrorState message="Your muted accounts could not be loaded. Everyone you muted is still muted." onRetry={() => { void load(); }} />
        </View>
      ) : users.length === 0 ? (
        <View style={s.center}>
          <VolumeX size={32} color={color.haze} />
          <Text style={s.empty}>No muted accounts</Text>
          <Text style={s.emptySub}>
            Users you mute will appear here. Muting is private — they won't be notified.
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
                name={primaryIdentityText(item, '')}
                size={44}
              />
              <View style={s.info}>
                <Text style={s.name} numberOfLines={1}>
                  {primaryIdentityText(item, 'Unknown')}
                </Text>
                {handleUnderName(item) ? (
                  <Text style={s.handle} numberOfLines={1}>{handleUnderName(item)}</Text>
                ) : null}
                {item.muteTypes && item.muteTypes.length > 0 ? (
                  <Text style={s.muteType} numberOfLines={1}>
                    {muteTypeLabel(item.muteTypes)}
                  </Text>
                ) : null}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Unmute"
                accessibilityState={{ busy: Boolean(unmuting === item.id) }}
                style={s.unmuteBtn}
                onPress={() => confirmUnmute(item)}
                disabled={unmuting === item.id}
                hitSlop={8}
              >
                {unmuting === item.id ? (
                  <ActivityIndicator size="small" color={color.mute} />
                ) : (
                  <Text style={s.unmuteBtnText}>Unmute</Text>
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
