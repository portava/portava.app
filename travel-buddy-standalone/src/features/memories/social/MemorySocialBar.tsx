/**
 * MemorySocialBar — like, save and share on a Memory (HM-F09, HM-F13).
 *
 *   Like  — StampButton, controlled by `useMemoryLike`, so the stamp gesture
 *           writes `memory_likes` (the table the count is read from) instead of
 *           an entity stamp the Memory's count never sees.
 *   Save  — non-owners only; `POST|DELETE /memories/:id/save`. The saved shelf
 *           is `/memory/saved`. A refused save rolls back and says so.
 *   Share — opens MemoryShareSheet (the server gate, then a Telegraph reference).
 */
import type { MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { Bookmark, BookmarkCheck, Share2 } from 'lucide-react-native';
import { color, space, type as t } from '../../../theme/tokens.ts';
import { StampButton } from '../../../components/stamps/StampButton.tsx';
import { useMemoryLike } from '../../../hooks/useMemoryLike.ts';
import { saveMemory, unsaveMemory } from '../../../services/memorySocial.ts';
import type { Memory } from '../../../services/memories.ts';
import { MemoryShareSheet } from './MemoryShareSheet.tsx'; import { tr } from '../../../i18n/index.ts';

export function MemorySocialBar({ memory, isOwner, access }: { memory: Memory; isOwner: boolean; access: MemoryDetailAccess }) {
  const like = useMemoryLike(memory.id, memory.likeCount ?? 0, memory.likedByMe ?? false, access);
  const savingNow = useRef(false);
  const [saved, setSaved] = useState(memory.savedByMe ?? false);
  const [saving, setSaving] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  useEffect(() => { setSaved(memory.savedByMe ?? false); }, [memory.id, memory.savedByMe]);

  const toggleSave = useCallback(async () => {
    if (savingNow.current || !access.isCurrent()) return;
    savingNow.current = true;
    const was = saved;
    setSaving(true);
    setSaved(!was);
    const res = await (was ? unsaveMemory : saveMemory)(memory.id, access);
    savingNow.current = false;
    if (!access.isCurrent()) return;
    setSaving(false);
    if (res.ok) { setSaved(res.savedByMe); return; }
    setSaved(was);
    Alert.alert(was ? tr('memories.couldNotRemoveFromSaved') : tr('memories.couldNotSave'), tr('memories.reloadMemoryCheckSavedStatus'));
  }, [access, saved, memory.id]);

  return (
    <View style={s.row}>
      <StampButton
        entityType="memory"
        entityId={memory.id}
        controlledStamp={like}
        iconSize={20}
      />
      {!isOwner ? (
        <Pressable
          testID="memory-save-toggle"
          onPress={toggleSave}
          disabled={saving}
          style={s.action}
          accessibilityRole="button"
          accessibilityState={{ selected: saved, busy: saving }}
          accessibilityLabel={saved ? tr('memories.removeFromSavedMemories') : tr('memories.saveThisMemory')}
          hitSlop={6}
        >
          {saving ? <ActivityIndicator size="small" color={color.signal} />
            : saved ? <BookmarkCheck size={20} color={color.signal} /> : <Bookmark size={20} color={color.ink} />}
          <Text style={s.label}>{saved ? tr('memories.saved') : tr('common.save')}</Text>
        </Pressable>
      ) : null}
      <Pressable
        testID="memory-share-open"
        onPress={() => access.isCurrent() && setShareOpen(true)}
        style={s.action}
        accessibilityRole="button"
        accessibilityLabel={tr('memories.shareThisMemory')}
        hitSlop={6}
      >
        <Share2 size={20} color={color.ink} />
        <Text style={s.label}>{tr('common.share')}</Text>
      </Pressable>
      {shareOpen && <MemoryShareSheet memoryId={memory.id} access={access} onClose={() => setShareOpen(false)} />}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.lg, marginTop: space.sm },
  action: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  label: { ...(t.small as object), color: color.ink, fontWeight: '600' },
});
