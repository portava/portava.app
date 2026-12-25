/**
 * Close Friends screen — full-page view of the Trusted Crew list.
 * Accessible from Settings → Privacy → Close Friends.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Pressable,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { forThisAccount } from '../src/services/forThisAccount.ts'; import { ltrInput } from '../src/i18n/direction';
import { Heart, Search, X } from 'lucide-react-native'; import { ArrowLeft } from '../src/components/icons/directional';
import { color, radius, space, type as t, avatar } from '../src/theme/tokens';
import {
  getCloseFriends, addCloseFriend, removeCloseFriend,
  type CloseFriend,
} from '../src/services/stories';
import { searchUsers } from '../src/services/follows';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { tr } from '../src/i18n/index.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function CloseFriendsScreen() {
  const insets = useSafeAreaInsets();
  const [friends, setFriends] = useState<CloseFriend[]>([]);
  const [loading, setLoading] = useState(true);
  const [addInput, setAddInput] = useState('');
  const [adding, setAdding] = useState(false); const [loadError, setLoadError] = useState(false); // a failed read is not "No Close Friends yet"
  const navBarScrollHandler = useNavBarScrollHandler();

  const load = useCallback(async () => {
    setLoading(true);
    const res = await getCloseFriends();
    setLoading(false);
    setLoadError(!res.ok); if (res.ok) setFriends(res.closeFriends);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleAdd() {
    const raw = addInput.trim().replace(/^@/, '');
    if (!raw) return;
    setAdding(true);

    // Resolve @handle → UUID if needed
    let userId = raw;
    if (!UUID_RE.test(raw)) {
      const sr = await searchUsers(raw, 20); if (!sr.ok || !sr.data) { setAdding(false); Alert.alert(tr('circle.couldntLookUpUsername'), tr('circle.weCouldntSearchJustNowSoNothing', { handle: `@${raw}` }), [{ text: tr('common.cancel'), style: 'cancel' }, { text: tr('common.retry'), onPress: () => { void handleAdd(); } }]); return; } // census-discovery §106 (tm-people): a failed lookup is not "Not found"
      const match = sr.data.find((u) => (u.username ?? '').toLowerCase() === raw.toLowerCase()); if (!match) { // the search matches %raw% on name and handle — only the exact handle is this person
        setAdding(false);
        Alert.alert(tr('circle.notFound'), tr('circle.noTravelerFoundUsernameMakeSureFollow', { handle: `@${raw}` }));
        return;
      }
      userId = match.id;
    }

    const res = await addCloseFriend(userId);
    setAdding(false);
    if (res.ok) {
      setAddInput('');
      await load();
    } else {
      Alert.alert(tr('circle.couldNotAdd'), errorCopy(res.message, tr('circle.userNotFoundMustFollowThemFirst')));
    }
  }

  async function handleRemove(userId: string, name: string) {
    Alert.alert(
      tr('circle.removeFromCloseFriends'),
      tr('circle.willNoLongerSeeCloseFriendsStories', { name }),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.remove'), style: 'destructive', onPress: forThisAccount(async () => {
            // The row leaves only when the server removed them: a failed remove
            // that looked done would leave them seeing Close Friends stories.
            const res = await removeCloseFriend(userId);
            if (!res.ok) {
              Alert.alert(tr('circle.notRemoved'), tr('circle.isStillListCanStillSeeClose', { name }));
              return;
            }
            setFriends((f) => f.filter((x) => x.userId !== userId));
          }),
        },
      ],
    );
  }

  return (
    <View style={[s.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={s.headerRow}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} style={s.backBtn} onPress={() => router.back()} hitSlop={8}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={[s.headerTitle]}>{tr('circle.trustedCrew')}</Text>
      </View>

      <View style={s.hero}>
        <Heart size={32} color={color.signal} fill={color.signal} />
        <Text style={s.heroTitle}>{tr('circle.trustedCrew')}</Text>
        <Text style={s.heroSub}>
          {tr('circle.onlyPeopleListSeeCloseFriendsStories')
}
        </Text>
      </View>

      {/* Add input */}
      <View style={s.addRow}>
        <Search size={16} color={color.mute} />
        <TextInput
          style={[s.addInput, ltrInput()]}
          placeholder={tr('circle.addByUsername')}
          placeholderTextColor={color.faint}
          value={addInput}
          onChangeText={setAddInput}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={handleAdd}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr('common.add')}
          accessibilityState={{ busy: Boolean(adding) }}
          onPress={handleAdd}
          disabled={!addInput.trim() || adding}
          style={[s.addBtn, (!addInput.trim() || adding) && { opacity: 0.4 }]}
        >
          {adding
            ? <ActivityIndicator size="small" color="#fff" />
            : <Text style={s.addBtnText}>{tr('common.add')}</Text>}
        </Pressable>
      </View>

      {loading ? (
        <ActivityIndicator color={color.deep} style={{ flex: 1 }} />
      ) : loadError && friends.length === 0 ? (
        <View style={s.empty} testID="close-friends-error">
          <Text style={s.emptyText}>{tr('circle.couldntLoadYourList')}</Text>
          <Text style={s.emptySub}>{tr('circle.yourTrustedCrewUnchangedCheckConnection')}</Text>
          <Pressable onPress={() => void load()} accessibilityRole="button" hitSlop={8}>
            <Text style={[s.emptySub, { color: color.signal, fontWeight: '600' }]}>{tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      ) : friends.length === 0 ? (
        <View style={s.empty}>
          <Text style={s.emptyText}>{tr('circle.noCloseFriendsYet')}</Text>
          <Text style={s.emptySub}>{tr('circle.addTravelerTheirUsernameAboveBuildTrusted')}</Text>
        </View>
      ) : (
        <FlatList keyboardShouldPersistTaps="handled"
          data={friends}
          keyExtractor={(item) => item.userId}
          renderItem={({ item }) => (
            <View style={s.row}>
              <View style={s.avatar} />
              <View style={{ flex: 1 }}>
                <Text style={s.name}>{item.name ?? item.handle ?? tr('circle.traveler')}</Text>
                {item.handle ? <Text style={s.handle}>@{item.handle}</Text> : null}
              </View>
              <Pressable
                onPress={() => handleRemove(item.userId, item.name ?? item.handle ?? tr('circle.traveler'))}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={tr('circle.removePerson', { name: item.name ?? item.handle ?? tr('circle.traveler') })}
              >
                <X size={18} color={color.mute} />
              </Pressable>
            </View>
          )}
          ItemSeparatorComponent={() => <View style={s.sep} />}
          contentContainerStyle={{ paddingHorizontal: space.md }}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { padding: 4 },
  headerTitle: { ...t.bodyStrong, color: color.ink, fontSize: 17 },
  hero: { alignItems: 'center', gap: space.sm, paddingVertical: space.xl, paddingHorizontal: space.lg },
  heroTitle: { ...t.heading, color: color.ink, fontSize: 20 },
  heroSub: { ...t.small, color: color.mute, textAlign: 'center', lineHeight: 18, maxWidth: 280 },
  addRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    marginHorizontal: space.md, marginBottom: space.md,
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.sm,
  },
  addInput: { flex: 1, minWidth: 0, ...t.body, lineHeight: undefined, minHeight: 22, color: color.ink, paddingVertical: 0 },
  addBtn: { backgroundColor: color.signal, paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill },
  addBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm, paddingHorizontal: space.xl },
  emptyText: { ...t.bodyStrong, color: color.ink },
  emptySub: { ...t.small, color: color.mute, textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md },
  avatar: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: color.haze },
  name: { ...t.bodyStrong, color: color.ink },
  handle: { ...t.small, color: color.mute },
  sep: { height: 1, backgroundColor: color.haze },
});
