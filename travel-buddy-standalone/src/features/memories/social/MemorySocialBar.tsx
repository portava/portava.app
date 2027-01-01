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
import { brand } from '../../../theme/brand.ts';
import { StampButton } from '../../../components/stamps/StampButton.tsx';
import { useMemoryLike } from '../../../hooks/useMemoryLike.ts';
import { saveMemory, unsaveMemory } from '../../../services/memorySocial.ts';
import type { Memory } from '../../../services/memories.ts';
import { MemoryShareSheet } from './MemoryShareSheet.tsx';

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
    Alert.alert(was ? 'Could not remove from saved' : 'Could not save', 'Reload this Memory to check its saved status.');
  }, [access, saved, memory.id]);

  return (
    <View style={s.row}>
      <StampButton
        entityType="memory"
        entityId={memory.id}
        controlledStamp={like}
        iconSize={26}
        style={[s.round, s.stamp]}
      />
      {!isOwner ? (
        <Pressable
          testID="memory-save-toggle"
          onPress={toggleSave}
          disabled={saving}
          style={({ pressed }) => [s.round, saved && s.on, pressed && s.pressed]}
          accessibilityRole="button"
          accessibilityState={{ selected: saved, busy: saving }} aria-pressed={saved}
          accessibilityLabel={saved ? 'Remove from saved memories' : 'Save this memory'}
          hitSlop={6}
        >
          {saving ? <ActivityIndicator size="small" color={saved ? brand.paper : brand.ink} />
            : saved ? <BookmarkCheck size={20} color={brand.paper} strokeWidth={2.3} /> : <Bookmark size={20} color={brand.ink} strokeWidth={2.3} />}
          <Text style={[s.label, saved && s.labelOn]}>{saved ? 'Saved' : 'Save'}</Text>
        </Pressable>
      ) : null}
      <Pressable
        testID="memory-share-open"
        onPress={() => access.isCurrent() && setShareOpen(true)}
        style={({ pressed }) => [s.round, pressed && s.pressed]}
        accessibilityRole="button"
        accessibilityLabel="Share this memory"
        hitSlop={6}
      >
        <Share2 size={20} color={brand.ink} strokeWidth={2.3} />
        <Text style={s.label}>Share</Text>
      </Pressable>
      {shareOpen && <MemoryShareSheet memoryId={memory.id} access={access} onClose={() => setShareOpen(false)} />}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 9 },
  round: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    minHeight: 52, borderRadius: 26, paddingHorizontal: 20, backgroundColor: brand.soft,
  },
  stamp: { paddingHorizontal: 16 },
  on: { backgroundColor: brand.ink },
  label: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  labelOn: { color: brand.paper },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
});
