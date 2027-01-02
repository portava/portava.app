/**
 * StampAdmirersSheet — bottom sheet listing users who admired a stamp.
 *
 * Each row shows avatar, display name (real name if opted-in, @handle otherwise),
 * and @handle. Tapping a row closes the sheet and navigates to that user's
 * public passport page.
 */
import React, { useState } from 'react';
import {
  View, Text, Pressable, FlatList, StyleSheet,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { Avatar } from '../ui/Avatar.tsx';
import { SheetEnd, SheetHandle, SheetHeader, sheetLook, SheetMessage } from '../ui/SheetParts.tsx';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { ChevronRight, Sparkles } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import type { StampAdmirer } from '../../services/stampAdmire.ts';
import {
  primaryIdentityText,
  secondaryIdentityText,
} from '../../lib/displayIdentity.ts';

interface Props {
  visible: boolean;
  admirers: StampAdmirer[];
  onClose: () => void;
}

interface RowProps {
  item: StampAdmirer;
  onClose: () => void;
}

function AdmirerRow({ item, onClose }: RowProps) {

  const identity = { displayName: item.displayName, username: item.username };
  const primary = primaryIdentityText(identity);
  const secondary = secondaryIdentityText(identity);

  function handlePress() {
    if (!item.username) return;
    // BUG CC/CD fix: close first, then navigate after the sheet animation
    // finishes to avoid the back-button-dead race.
    closeThenNavigate(onClose, `/passport/${item.username}`);
  }

  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [s.row, pressed && s.pressed]} onPress={handlePress} android_ripple={{ color: brand.line }}>
      <Avatar uri={item.avatarUrl} name={primary.replace(/^@/, '')} size={AVATAR_SIZE} />

      <View style={s.info}>
        <View style={s.nameRow}>
          <Text style={s.name} numberOfLines={1}>{primary}</Text>
          {item.verified ? <VerifiedStamp size="sm" /> : null}
        </View>
        {secondary ? <Text style={s.handle} numberOfLines={1}>{secondary}</Text> : null}
      </View>
      {item.username ? <ChevronRight size={20} color={brand.secondary} strokeWidth={2.2} /> : null}
    </Pressable>
  );
}

export function StampAdmirersSheet({ visible, admirers, onClose }: Props) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={s.room}>
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />
      <View style={[sheetLook.page, s.sheet]}>
        <SheetHandle />
        <SheetHeader title="Admirers" onClose={onClose} closeLabel="Close stamp admirers" />

        {admirers.length === 0 ? (
          <SheetMessage icon={Sparkles} title="No admirers yet" />
        ) : (
          <FlatList
            data={admirers}
            keyExtractor={(item) => item.userId}
            renderItem={({ item }) => <AdmirerRow item={item} onClose={onClose} />}
            showsVerticalScrollIndicator={false}
            style={s.list}
          />
        )}
        <SheetEnd />
      </View>
      </View>
    </Modal>
  );
}

const AVATAR_SIZE = avatar.s52;

const s = StyleSheet.create({
  room: { flex: 1, justifyContent: 'flex-end' },
  sheet: { maxHeight: '76%' },
  list: { flexGrow: 0, flexShrink: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 72, paddingHorizontal: 20, paddingVertical: 10 },
  info: { flex: 1, gap: 1 },
  name: { flexShrink: 1, fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  handle: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  pressed: { opacity: 0.86, transform: [{ scale: 0.985 }] },
});
