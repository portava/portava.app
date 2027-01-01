/**
 * Close Friends screen — full-page view of the Trusted Crew list.
 * Accessible from Settings → Privacy → Close Friends.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Pressable,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { forThisAccount } from '../src/services/forThisAccount.ts';
import { Search, X } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader.tsx'; import { Avatar } from '../src/components/ui/Avatar.tsx'; import { field } from '../src/components/ui/formKit.tsx';
import { circle, EDGE } from '../src/components/circle/circleLook.ts'; import { brand } from '../src/theme/brand.ts';
import {
  getCloseFriends, addCloseFriend, removeCloseFriend,
  type CloseFriend,
} from '../src/services/stories';
import { searchUsers } from '../src/services/follows';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function CloseFriendsScreen() {
  const insets = useSafeAreaInsets();
  const [friends, setFriends] = useState<CloseFriend[]>([]);
  const [loading, setLoading] = useState(true);
  const [addInput, setAddInput] = useState('');
  const [typing, setTyping] = useState(false); const [adding, setAdding] = useState(false); const [loadError, setLoadError] = useState(false); // a failed read is not "No Close Friends yet"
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
      const sr = await searchUsers(raw, 20); if (!sr.ok || !sr.data) { setAdding(false); Alert.alert("Couldn't look up that username", `We couldn't search for "@${raw}" just now, so nothing was checked.`, [{ text: 'Cancel', style: 'cancel' }, { text: 'Retry', onPress: () => { void handleAdd(); } }]); return; } // census-discovery §106 (tm-people): a failed lookup is not "Not found"
      const match = sr.data.find((u) => (u.username ?? '').toLowerCase() === raw.toLowerCase()); if (!match) { // the search matches %raw% on name and handle — only the exact handle is this person
        setAdding(false);
        Alert.alert('Not found', `No traveler found with username "@${raw}". Make sure you follow them first.`);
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
      Alert.alert('Could not add', errorCopy(res.message, 'Check that you follow this person, then try again.'));
    }
  }

  async function handleRemove(userId: string, name: string) {
    Alert.alert(
      'Remove from Close Friends?',
      `${name} will no longer see your Close Friends stories.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove', style: 'destructive', onPress: forThisAccount(async () => {
            // The row leaves only when the server removed them: a failed remove
            // that looked done would leave them seeing Close Friends stories.
            const res = await removeCloseFriend(userId);
            if (!res.ok) {
              Alert.alert('Not removed', `${name} is still on your list and can still see your Close Friends stories. Try again.`);
              return;
            }
            setFriends((f) => f.filter((x) => x.userId !== userId));
          }),
        },
      ],
    );
  }

  return (
    <View style={[s.root, { paddingBottom: insets.bottom }]}>
      <AppHeader variant="detail" title="Trusted Crew" onBack={() => returnToPreviousScreen('/settings')} />

      <Text style={s.intro}>
        Only people on this list see your Close Friends stories.
        They are never notified that they are on the list.
      </Text>

      {/* Add input */}
      <View style={[field.box, field.row, s.addRow, typing && field.on]}>
        <Search size={20} strokeWidth={2.2} color={brand.ink} />
        <TextInput
          style={[field.typed, s.addInput]}
          onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
          placeholder="Add by @username" accessibilityLabel="Add by @username"
          placeholderTextColor={brand.secondary}
          value={addInput}
          onChangeText={setAddInput}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={handleAdd}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add"
          accessibilityState={{ busy: Boolean(adding) }}
          onPress={handleAdd}
          disabled={!addInput.trim() || adding}
          style={({ pressed }) => [circle.act, s.addBtn, !addInput.trim() && circle.off, pressed && circle.pressed]}
        >
          {adding
            ? <ActivityIndicator size="small" color={brand.paper} />
            : <Text style={circle.actText}>Add</Text>}
        </Pressable>
      </View>

      {loading ? (
        <ActivityIndicator color={brand.ink} style={{ flex: 1 }} />
      ) : loadError && friends.length === 0 ? (
        <View style={s.empty} testID="close-friends-error">
          <Text style={circle.section}>Couldn't load your list</Text>
          <Text style={circle.words}>Your Trusted Crew is unchanged. Check your connection and try again.</Text>
          <Pressable onPress={() => void load()} accessibilityRole="button" style={({ pressed }) => [circle.main, s.again, pressed && circle.pressed]}>
            <Text style={circle.mainText}>Try again</Text>
          </Pressable>
        </View>
      ) : friends.length === 0 ? (
        <View style={s.empty}>
          <Text style={circle.section}>No Close Friends yet</Text>
          <Text style={circle.words}>Add a traveler by their @username above to build your Trusted Crew.</Text>
        </View>
      ) : (
        <FlatList keyboardShouldPersistTaps="handled"
          data={friends}
          keyExtractor={(item) => item.userId}
          renderItem={({ item }) => (
            <View style={circle.person}>
              <Avatar uri={item.avatarUrl} name={primaryIdentityText(item).replace(/^@/, '')} size={52} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={circle.name}>{primaryIdentityText(item)}</Text>
                {handleUnderName(item) ? <Text style={circle.handle}>{handleUnderName(item)}</Text> : null}
              </View>
              <Pressable
                onPress={() => handleRemove(item.userId, primaryIdentityText(item))}
                style={({ pressed }) => [circle.round, pressed && circle.pressed]}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${primaryIdentityText(item)}`}
              >
                <X size={20} strokeWidth={2.3} color={brand.ink} />
              </Pressable>
            </View>
          )}
          contentContainerStyle={[circle.column, { paddingHorizontal: EDGE, paddingTop: 8 }]}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  intro: { ...circle.words, marginHorizontal: EDGE, marginTop: 6, marginBottom: 18, maxWidth: 480 },
  addRow: { marginHorizontal: EDGE, marginBottom: 8, paddingVertical: 4, paddingRight: 5 },
  addInput: { flex: 1, minWidth: 0, minHeight: 42, paddingVertical: 0 },
  addBtn: { minWidth: 72, minHeight: 42, borderRadius: 13 },
  empty: { paddingHorizontal: EDGE, paddingTop: 28, gap: 8 },
  again: { alignSelf: 'flex-start', marginTop: 10 },
});
