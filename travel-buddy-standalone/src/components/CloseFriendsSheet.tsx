/**
 * CloseFriendsSheet — bottom sheet for managing the Close Friends / Trusted Crew list.
 * Shows current members with remove option. Add by user ID via text input.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Pressable,
  StyleSheet, Text, TextInput, View,
} from 'react-native'; import { Modal, DraftDismiss, DraftInput } from './ui/Modal.tsx';
import { forThisAccount } from '../services/forThisAccount.ts';
import { X, Heart } from 'lucide-react-native';
import { space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { Avatar } from './ui/Avatar.tsx';
import { SHEET_PAD, SheetEnd, SheetHandle, SheetHeader, SheetMessage, SheetSkeleton, sheetLook } from './ui/SheetParts.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx'; import { errorCopy } from '../lib/errorCopy.ts'; import { primaryIdentityText, handleUnderName } from '../lib/displayIdentity.ts';
import {
  getCloseFriends, addCloseFriend, removeCloseFriend,
  type CloseFriend,
} from '../services/stories.ts';

interface Props {
  visible: boolean;
  onClose: () => void;
}

export function CloseFriendsSheet({ visible, onClose }: Props) {
  const [friends, setFriends] = useState<CloseFriend[]>([]);
  const [loading, setLoading] = useState(true);
  const [addInput, setAddInput] = useState('');
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await getCloseFriends();
    setLoading(false);
    if (res.ok) setFriends(res.closeFriends);
  }, []);

  useEffect(() => {
    if (visible) load();
  }, [visible, load]);

  async function handleAdd() {
    const userId = addInput.trim();
    if (!userId) return;
    setAdding(true);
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
            const res = await removeCloseFriend(userId);
            if (!res.ok) { // the row leaves only when the server removed them, as in app/close-friends.tsx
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
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
      <DraftDismiss accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />
      <View style={[sheetLook.page, s.sheet]}>
        <SheetHandle />
        <SheetHeader title="Close Friends" onClose={onClose} subtitle="Only people on this list can see your Close Friends stories. They are not notified." />

        {/* Add by user ID */}
        <View style={s.addRow}>
          <DraftInput
            style={s.addInput}
            placeholder="Enter user ID to add..." accessibilityLabel="User ID to add"
            placeholderTextColor={brand.secondary}
            value={addInput}
            onChangeText={setAddInput}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={handleAdd}
          />
          <Pressable onPress={handleAdd} accessibilityLabel="Add" accessibilityState={{ busy: adding }} disabled={!addInput.trim() || adding} style={[s.addBtn, (!addInput.trim() || adding) && { opacity: 0.4 }]}>
            {adding ? <ActivityIndicator size="small" color="#fff" /> : <Text style={s.addBtnText}>Add</Text>}
          </Pressable>
        </View>

        {loading ? (
          <SheetSkeleton rows={3} face={48} round label="Loading Close Friends" />
        ) : friends.length === 0 ? (
          <SheetMessage icon={Heart} title="No Close Friends yet" text="Add people above to share your Close Friends stories with them." />
        ) : (
          <FlatList keyboardShouldPersistTaps="handled"
            data={friends}
            keyExtractor={(item) => item.userId}
            style={{ maxHeight: 360 }}
            renderItem={({ item }) => (
              <View style={s.friendRow}>
                <Avatar uri={item.avatarUrl} name={primaryIdentityText(item)} kind="person" size={48} />
                <View style={{ flex: 1 }}>
                  <Text style={s.friendName}>{primaryIdentityText(item)}</Text>
                  {handleUnderName(item) ? <Text style={s.friendHandle}>{handleUnderName(item)}</Text> : null}
                </View>
                <Pressable
                  accessibilityRole="button" accessibilityLabel={`Remove ${primaryIdentityText(item)}`}
                  onPress={() => handleRemove(item.userId, primaryIdentityText(item))}
                  hitSlop={{ top: 10, bottom: 10, left: 20 }}
                  style={s.removeBtn}
                >
                  <X size={20} color={brand.ink} strokeWidth={2.3} />
                </Pressable>
              </View>
            )}
          />
        )}
        <SheetEnd />
      </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { maxHeight: '88%' },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 56, marginHorizontal: SHEET_PAD, paddingLeft: space.lg, paddingRight: 6, marginBottom: space.md, borderRadius: 999, backgroundColor: brand.soft },
  addInput: { flex: 1, minHeight: 44, fontSize: 17, color: brand.ink, paddingVertical: 0 },
  addBtn: { minHeight: 44, minWidth: 72, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink, paddingHorizontal: 18, borderRadius: 999 },
  addBtnText: { color: brand.paper, fontWeight: '700', fontSize: 16, lineHeight: 20, letterSpacing: -0.25 },
  friendRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 68, paddingHorizontal: SHEET_PAD, paddingVertical: space.sm },
  friendName: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  friendHandle: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
  removeBtn: { padding: 6 },
});
