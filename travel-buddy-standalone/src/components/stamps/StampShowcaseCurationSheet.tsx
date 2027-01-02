/**
 * StampShowcaseCurationSheet — bottom sheet for selecting and reordering
 * up to MAX_SHOWCASE stamps on the user's showcase.
 *
 * Drag pattern mirrors PassportSectionReorderSheet (PanResponder / ROW_HEIGHT
 * swap), applied only to the selected-items section.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, Animated, PanResponder,
  ScrollView,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { GripVertical, Check, Plus } from 'lucide-react-native';
import type { PassportStampNew } from '../../services/passportStamps.ts';
import { saveShowcase, MAX_SHOWCASE } from '../../services/stampShowcase.ts';
import { toLegacyStamp } from '../../services/passportStampMappers.ts';
import { UniversalStampArtwork } from './UniversalStampArtwork.tsx';
import { brand } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { DANGER } from '../ui/formKit.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetHandle, SheetHeader, SheetLabel, sheetLook } from '../ui/SheetParts.tsx';

import { RARITY_LABEL, normalizeRarity } from '../../lib/stampRarity.ts';
import { spokenValue } from '../../lib/spokenValue.ts';

const ROW_HEIGHT = 84;

interface Props {
  visible: boolean;
  stamps: PassportStampNew[];
  /** The current showcase IDs (in display order). */
  currentIds: string[];
  onClose: () => void;
  /** Called with the updated ordered ID list after a successful save. */
  onSaved: (orderedIds: string[]) => void;
}

export function StampShowcaseCurationSheet({
  visible, stamps, currentIds, onClose, onSaved,
}: Props) {
  // Selected IDs in display order (draft state while sheet is open).
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [saveFailed, setSaveFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  // Drag state (for the selected list reorder section).
  const [dragId, setDragId] = useState<string | null>(null);
  const dragY = useRef(new Animated.Value(0)).current;

  // Reset draft on open.
  useEffect(() => {
    if (visible) {
      setSaveFailed(false);
      setSelectedIds(currentIds.slice(0, MAX_SHOWCASE));
      setDragId(null);
      dragY.setValue(0);
    }
  }, [visible, currentIds, dragY]);

  // Refs for PanResponder (always sees fresh state).
  const selectedRef = useRef(selectedIds);
  selectedRef.current = selectedIds;
  const dragIdRef = useRef(dragId);
  dragIdRef.current = dragId;
  const dyOffsetRef = useRef(0);

  const beginDrag = useCallback((id: string) => {
    dyOffsetRef.current = 0;
    dragY.setValue(0);
    setDragId(id);
  }, [dragY]);

  const endDrag = useCallback(() => {
    setDragId(null);
    dragY.setValue(0);
  }, [dragY]);

  const makeResponder = useCallback((id: string) =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 4,
      onPanResponderGrant: () => beginDrag(id),
      onPanResponderMove: (_e, g) => {
        const activeId = dragIdRef.current;
        if (!activeId) return;
        const dy = g.dy - dyOffsetRef.current;
        dragY.setValue(dy);
        const current = selectedRef.current;
        const fromIndex = current.indexOf(activeId);
        const targetIndex = Math.min(
          current.length - 1,
          Math.max(0, fromIndex + Math.round(dy / ROW_HEIGHT)),
        );
        if (targetIndex !== fromIndex) {
          const next = current.filter((k) => k !== activeId);
          next.splice(targetIndex, 0, activeId);
          setSelectedIds(next);
          dyOffsetRef.current += (targetIndex - fromIndex) * ROW_HEIGHT;
          dragY.setValue(g.dy - dyOffsetRef.current);
        }
      },
      onPanResponderRelease: endDrag,
      onPanResponderTerminate: endDrag,
    }), [beginDrag, endDrag, dragY]);

  const toggleStamp = useCallback((id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) {
        return prev.filter((x) => x !== id);
      }
      if (prev.length >= MAX_SHOWCASE) return prev; // cap reached
      return [...prev, id];
    });
  }, []);

  const handleSave = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    setSaveFailed(false);
    let ok = false;
    try {
      ok = await saveShowcase(selectedIds);
    } catch {
      // A rejected request leaves the same draft available to retry.
    } finally {
      setSaving(false);
    }
    if (!ok) {
      setSaveFailed(true);
      return;
    }
    onSaved(selectedIds);
    onClose();
  }, [saving, selectedIds, onSaved, onClose]);

  function moveStamp(id: string, offset: number) {
    if (saving || dragId) return;
    setSelectedIds(current => {
      const from = current.indexOf(id);
      const to = from + offset;
      if (from < 0 || to < 0 || to >= current.length) return current;
      const next = [...current];
      next.splice(from, 1);
      next.splice(to, 0, id);
      return next;
    });
  }

  // Derived: map stamp id → stamp for quick lookup.
  const stampById = React.useMemo(() => {
    const m: Record<string, PassportStampNew> = {};
    for (const s of stamps) m[s.id] = s;
    return m;
  }, [stamps]);

  // Stamps not yet in the selected list (picker section below).
  const unselected = stamps.filter((s) => !selectedIds.includes(s.id));

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />
      <View style={[sheetLook.page, sheetLook.pageAtFoot, cs.sheet]}>
        <SheetHandle />
        <SheetHeader title="Feature your stamps" titleLines={2} />
        <Text style={cs.subtitle}>
          Select up to {MAX_SHOWCASE} stamps and drag to reorder. Your first three public city stamps appear on shared Passports when your stamps and profile are public.
        </Text>

        <ScrollView
          style={cs.scrollArea}
          contentContainerStyle={cs.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* ── Selected section (draggable) ───────────────────────────── */}
          {selectedIds.length > 0 && (
            <SheetLabel style={cs.sectionLabel}>{`Featured, ${selectedIds.length} of ${MAX_SHOWCASE}`}</SheetLabel>
          )}
          <View style={{ height: ROW_HEIGHT * selectedIds.length }}>
            {selectedIds.map((id, index) => {
              const stamp = stampById[id];
              if (!stamp) return null;
              const legacy = toLegacyStamp(stamp);
              const name = stamp.titleOverride ?? stamp.definition?.name ?? legacy.label;
              const artUrl = stamp.activeArtworkUrl;
              const isDragging = dragId === id;
              return (
                <Animated.View
                  key={id}
                  style={[
                    cs.selectedRow,
                    { top: index * ROW_HEIGHT },
                    isDragging && cs.draggingRow,
                    isDragging && { transform: [{ translateY: dragY }] },
                  ]}
                >
                  {/* Artwork */}
                  <View style={cs.artFrame}>
                    <UniversalStampArtwork
                      isOwner
                      activeArtworkUrl={artUrl}
                      thumbnailUrl={stamp.thumbnailUrl}
                      stamp={legacy}
                      size={ART_SIZE}
                      showPendingLabel={false}
                    />
                  </View>

                  <View style={cs.rowInfo}>
                    <Text style={cs.rowName} numberOfLines={1}>{name}</Text>
                    <Text style={cs.rowMeta} numberOfLines={1}>{metaOf(stamp)}</Text>
                  </View>

                  {/* Deselect */}
                  <Pressable hitSlop={{ top: 10, right: 8, bottom: 10, left: 12 }}
                    style={cs.checkBox}
                    onPress={() => toggleStamp(id)}
                    accessibilityRole="checkbox"
                    accessibilityLabel={`Remove ${name} from showcase`}
                    accessibilityState={{ checked: true }} aria-checked={true}
                  >
                    <Check size={17} color={brand.ink} strokeWidth={3} />
                  </Pressable>

                  {/* Drag grip */}
                  <View
                    {...makeResponder(id).panHandlers}
                    style={cs.grip}
                    accessible
                    accessibilityRole="adjustable"
                    accessibilityLabel={`Reorder ${name}`}
                    accessibilityValue={{ min: 1, max: selectedIds.length, now: index + 1 }}
                    accessibilityState={{ disabled: saving || selectedIds.length < 2 }}
                    accessibilityActions={[{ name: 'decrement', label: 'Move up' }, { name: 'increment', label: 'Move down' }]}
                    onAccessibilityAction={({ nativeEvent }) => {
                      if (nativeEvent.actionName === 'decrement') moveStamp(id, -1);
                      if (nativeEvent.actionName === 'increment') moveStamp(id, 1);
                    }}
                  >
                    <GripVertical size={24} color={brand.ink} strokeWidth={2.2} />
                  </View>
                </Animated.View>
              );
            })}
          </View>

          {/* ── Unselected section (picker) ────────────────────────────── */}
          {unselected.length > 0 && (
            <>
              <SheetLabel style={cs.sectionLabel}>Your stamps</SheetLabel>
              {unselected.map((stamp) => {
                const legacy = toLegacyStamp(stamp);
                const name = stamp.titleOverride ?? stamp.definition?.name ?? legacy.label;
                const artUrl = stamp.activeArtworkUrl;
                const atCap = selectedIds.length >= MAX_SHOWCASE;
                return (
                  <Pressable
                    key={stamp.id}
                    style={({ pressed }) => [cs.unselectedRow, atCap && cs.unselectedRowDimmed, pressed && cs.pressed]}
                    onPress={() => toggleStamp(stamp.id)}
                    disabled={atCap}
                    accessibilityRole="checkbox"
                    accessibilityLabel={`Add ${name} to showcase`} accessibilityValue={spokenValue(metaOf(stamp))}
                    accessibilityState={{ checked: false }} aria-checked={false}
                  >
                    <View style={cs.artFrame}>
                      <UniversalStampArtwork
                        isOwner
                        activeArtworkUrl={artUrl}
                        thumbnailUrl={stamp.thumbnailUrl}
                        stamp={legacy}
                        size={ART_SIZE}
                        showPendingLabel={false}
                      />
                    </View>
                    <View style={cs.rowInfo}>
                      <Text style={cs.rowName} numberOfLines={1}>{name}</Text>
                      <Text style={cs.rowMeta} numberOfLines={1}>{metaOf(stamp)}</Text>
                    </View>
                    <View style={cs.emptyCheck}><Plus size={18} color={brand.ink} strokeWidth={2.6} /></View>
                  </Pressable>
                );
              })}
            </>
          )}
        </ScrollView>

        {/* ── Footer ────────────────────────────────────────────────────── */}
        {saveFailed && <Text accessibilityRole="alert" style={cs.failed}>Could not save your showcase. Please try again.</Text>}
        <View style={cs.footer}>
          <SheetButton tone="quiet" label="Cancel" onPress={onClose} disabled={saving} style={cs.cancelBtn} />
          <SheetButton label="Save" accessibilityLabel="Save showcase" accessibilityState={{ busy: saving }} busy={saving} onPress={handleSave} disabled={saving} style={cs.saveBtn} />
        </View>
        <SheetEnd min={16} />
      </View>
    </Modal>
  );
}

const ART_SIZE = 64;

/** Where a stamp is from, and how rare it is: a word and not a dot of a colour. */
function metaOf(stamp: PassportStampNew) {
  return [stamp.city, stamp.country, RARITY_LABEL[normalizeRarity(stamp.definition?.rarity)]].filter(Boolean).join(', ');
}

const cs = StyleSheet.create({
  sheet: { maxHeight: '90%' },
  subtitle: { fontSize: 16, lineHeight: 22, fontWeight: '500', letterSpacing: -0.25, color: brand.secondary, paddingHorizontal: SHEET_PAD },
  scrollArea: { flexShrink: 1 },
  scrollContent: { paddingHorizontal: SHEET_PAD, paddingBottom: 18 },
  sectionLabel: { paddingHorizontal: 0 },

  /* Draggable selected rows */
  selectedRow: { position: 'absolute', left: 0, right: 0, height: ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: brand.paper },
  draggingRow: { zIndex: 10, elevation: 6, borderRadius: 22, shadowColor: brand.ink, shadowOpacity: 0.2, shadowRadius: 16, shadowOffset: { width: 0, height: 6 } },

  /* Unselected picker rows */
  unselectedRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: ROW_HEIGHT },
  unselectedRowDimmed: { opacity: 0.4 },
  pressed: { opacity: 0.92, transform: [{ scale: 0.985 }] },

  artFrame: { width: ART_SIZE, height: ART_SIZE, flexShrink: 0 },
  rowInfo: { flex: 1, minWidth: 0, gap: 1 },
  rowName: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  rowMeta: { fontSize: 15, lineHeight: 20, fontWeight: '500', letterSpacing: -0.2, color: brand.secondary },

  checkBox: { width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  emptyCheck: { width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  grip: { paddingVertical: 14, paddingLeft: 8, paddingRight: 4, flexShrink: 0 },

  failed: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: DANGER, paddingHorizontal: SHEET_PAD, paddingTop: 10 },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: SHEET_PAD, paddingTop: 12 },
  cancelBtn: { flexGrow: 0, flexShrink: 0 },
  saveBtn: { flex: 1 },
});
