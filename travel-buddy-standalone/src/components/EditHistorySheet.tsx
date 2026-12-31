/**
 * EditHistorySheet — owner-only bottom sheet showing the edit history of a post.
 *
 * Lists content changes in reverse-chronological order.
 * Only the post owner can view this; the backend enforces it.
 */
import React, { useEffect, useState, useCallback } from 'react';
import {
  View,
  Text,
  Pressable,
  FlatList,
  StyleSheet,
} from 'react-native';
import { Modal } from './ui/Modal.tsx';
import { History } from 'lucide-react-native';
import { space } from '../theme/tokens.ts';
import { brand, corner } from '../theme/brand.ts';
import { SHEET_PAD, SheetEnd, SheetHandle, SheetHeader, SheetMessage, SheetSkeleton, sheetLook } from './ui/SheetParts.tsx';
import { getEditHistory, type EditHistoryEntry } from '../services/postEngagement.ts';

interface Props {
  visible: boolean;
  postId: string;
  onClose: () => void;
}

function timeLabel(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function EditItem({ entry }: { entry: EditHistoryEntry }) {
  return (
    <View style={s.entry}>
      <Text style={s.entryTime}>{timeLabel(entry.editedAt)}</Text>
      {entry.oldContent != null && (
        <View style={s.block}>
          <Text style={s.blockLabel}>Before</Text>
          <Text style={s.blockText} numberOfLines={4}>{entry.oldContent}</Text>
        </View>
      )}
      {entry.newContent != null && (
        <View style={[s.block, s.blockNew]}>
          <Text style={s.blockLabel}>After</Text>
          <Text style={s.blockText} numberOfLines={4}>{entry.newContent}</Text>
        </View>
      )}
    </View>
  );
}

export function EditHistorySheet({ visible, postId, onClose }: Props) {
  const [loading, setLoading] = useState(false);
  const [edits, setEdits] = useState<EditHistoryEntry[] | null>([]);

  const load = useCallback(async () => {
    setLoading(true);
    const data = await getEditHistory(postId);
    setEdits(data);
    setLoading(false);
  }, [postId]);

  useEffect(() => {
    if (visible) load();
  }, [visible, load]);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />
      <View style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}>
        <SheetHandle />
        <SheetHeader title="Edit History" onClose={onClose} />

        {loading ? (
          <SheetSkeleton rows={3} face={44} round={false} label="Loading edits" />
        ) : !edits ? (
          <SheetMessage icon={History} failed title="The edits could not be loaded." action={{ label: 'Try again', onPress: () => { void load(); } }} />
        ) : edits.length === 0 ? (
          <SheetMessage icon={History} title="No edits recorded yet." />
        ) : (
          <FlatList
            data={edits}
            keyExtractor={(e) => e.id}
            renderItem={({ item }) => <EditItem entry={item} />}
            contentContainerStyle={s.list}
            style={s.scroll}
            showsVerticalScrollIndicator={false}
          />
        )}
        <SheetEnd />
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { maxHeight: '85%' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  list: { paddingHorizontal: SHEET_PAD, paddingBottom: space.lg, gap: space.xl },
  entry: { gap: space.sm },
  entryTime: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  block: { backgroundColor: brand.soft, borderRadius: corner.ticket, padding: space.lg, gap: 4 },
  blockNew: { backgroundColor: brand.tint },
  blockLabel: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: brand.ink },
  blockText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
});
