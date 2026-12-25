/**
 * StampShowcaseCurationSheet — bottom sheet for selecting and reordering
 * up to MAX_SHOWCASE stamps on the user's showcase.
 *
 * Drag pattern mirrors PassportSectionReorderSheet (PanResponder / ROW_HEIGHT
 * swap), applied only to the selected-items section.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Modal, Pressable, StyleSheet, Animated, PanResponder,
  ScrollView, ActivityIndicator,
} from 'react-native';
import { GripVertical, Check } from 'lucide-react-native';
import type { PassportStampNew } from '../../services/passportStamps.ts';
import { saveShowcase, MAX_SHOWCASE } from '../../services/stampShowcase.ts';
import { toLegacyStamp } from '../../services/passportStampMappers.ts';
import { UniversalStampArtwork } from './UniversalStampArtwork.tsx';
import { color, space, radius, type as t, dot, icon } from '../../theme/tokens.ts';

import { RARITY_COLORS, normalizeRarity } from '../../lib/stampRarity.ts'; import { placeWithCountry, tr } from '../../i18n/index.ts';

const ROW_HEIGHT = 60;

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
      <Pressable accessible={false} style={cs.overlay} onPress={onClose} />
      <View style={cs.sheet}>
        <View style={cs.handle} />
        <Text style={cs.title}>{tr('stamps.featureYourStamps')}</Text>
        <Text style={cs.subtitle}>
          {tr('stamps.selectUpStampsDragReorder', { maxShowcase: MAX_SHOWCASE })}
        </Text>

        <ScrollView
          style={cs.scrollArea}
          contentContainerStyle={cs.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* ── Selected section (draggable) ───────────────────────────── */}
          {selectedIds.length > 0 && (
            <View style={cs.sectionHeader}>
              <Text style={cs.sectionLabel}>
                {tr('stamps.featured', { count: selectedIds.length, maxShowcase: MAX_SHOWCASE })}
              </Text>
            </View>
          )}
          <View style={{ height: ROW_HEIGHT * selectedIds.length }}>
            {selectedIds.map((id, index) => {
              const stamp = stampById[id];
              if (!stamp) return null;
              const legacy = toLegacyStamp(stamp);
              const name = stamp.titleOverride ?? stamp.definition?.name ?? legacy.label;
              const rarity = stamp.definition?.rarity ?? 'common';
              const rarityColor = RARITY_COLORS[normalizeRarity(rarity)].ring;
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
                      activeArtworkUrl={artUrl}
                      thumbnailUrl={stamp.thumbnailUrl}
                      stamp={legacy}
                      size={ROW_HEIGHT - 16}
                      showPendingLabel={false}
                    />
                    <View style={[cs.rarityDot, { backgroundColor: rarityColor }]} />
                  </View>

                  <View style={cs.rowInfo}>
                    <Text style={cs.rowName} numberOfLines={1}>{name}</Text>
                    {(stamp.city || stamp.country) && (
                      <Text style={cs.rowMeta} numberOfLines={1}>
                        {placeWithCountry(stamp.city, stamp.country)}
                      </Text>
                    )}
                  </View>

                  {/* Deselect */}
                  <Pressable
                    style={cs.checkBox}
                    onPress={() => toggleStamp(id)}
                    accessibilityRole="checkbox"
                    accessibilityLabel={tr('stamps.removeFromShowcase', { name })}
                    accessibilityState={{ checked: true }}
                  >
                    <Check size={14} color="#fff" strokeWidth={3} />
                  </Pressable>

                  {/* Drag grip */}
                  <View
                    {...makeResponder(id).panHandlers}
                    style={cs.grip}
                    accessible
                    accessibilityRole="adjustable"
                    accessibilityLabel={tr('stamps.reorder', { name })}
                    accessibilityValue={{ min: 1, max: selectedIds.length, now: index + 1 }}
                    accessibilityState={{ disabled: saving || selectedIds.length < 2 }}
                    accessibilityActions={[{ name: 'decrement', label: tr('stamps.moveUp') }, { name: 'increment', label: tr('stamps.moveDown') }]}
                    onAccessibilityAction={({ nativeEvent }) => {
                      if (nativeEvent.actionName === 'decrement') moveStamp(id, -1);
                      if (nativeEvent.actionName === 'increment') moveStamp(id, 1);
                    }}
                  >
                    <GripVertical size={20} color={color.faint} />
                  </View>
                </Animated.View>
              );
            })}
          </View>

          {/* ── Unselected section (picker) ────────────────────────────── */}
          {unselected.length > 0 && (
            <>
              <View style={cs.sectionHeader}>
                <Text style={cs.sectionLabel}>{tr('stamps.yourStamps')}</Text>
              </View>
              {unselected.map((stamp) => {
                const legacy = toLegacyStamp(stamp);
                const name = stamp.titleOverride ?? stamp.definition?.name ?? legacy.label;
                const rarity = stamp.definition?.rarity ?? 'common';
                const rarityColor = RARITY_COLORS[normalizeRarity(rarity)].ring;
                const artUrl = stamp.activeArtworkUrl;
                const atCap = selectedIds.length >= MAX_SHOWCASE;
                return (
                  <Pressable
                    key={stamp.id}
                    style={[cs.unselectedRow, atCap && cs.unselectedRowDimmed]}
                    onPress={() => toggleStamp(stamp.id)}
                    disabled={atCap}
                    accessibilityRole="checkbox"
                    accessibilityLabel={tr('stamps.addToShowcase', { name })}
                    accessibilityState={{ checked: false }}
                  >
                    <View style={cs.artFrame}>
                      <UniversalStampArtwork
                        activeArtworkUrl={artUrl}
                        thumbnailUrl={stamp.thumbnailUrl}
                        stamp={legacy}
                        size={ROW_HEIGHT - 16}
                        showPendingLabel={false}
                      />
                      <View style={[cs.rarityDot, { backgroundColor: rarityColor }]} />
                    </View>
                    <View style={cs.rowInfo}>
                      <Text style={cs.rowName} numberOfLines={1}>{name}</Text>
                      {(stamp.city || stamp.country) && (
                        <Text style={cs.rowMeta} numberOfLines={1}>
                          {placeWithCountry(stamp.city, stamp.country)}
                        </Text>
                      )}
                    </View>
                    <View style={cs.emptyCheck} />
                  </Pressable>
                );
              })}
            </>
          )}
        </ScrollView>

        {/* ── Footer ────────────────────────────────────────────────────── */}
        {saveFailed && <Text accessibilityRole="alert">{tr('stamps.couldNotSaveShowcasePleaseTryAgain')}</Text>}
        <View style={cs.footer}>
          <Pressable style={cs.cancelBtn} onPress={onClose} disabled={saving}>
            <Text style={cs.cancelText}>{tr('common.cancel')}</Text>
          </Pressable>
          <Pressable
            style={[cs.saveBtn, saving && { opacity: 0.6 }]}
            onPress={handleSave}
            disabled={saving}
            accessibilityRole="button"
            accessibilityLabel={tr('stamps.saveShowcase')}
          >
            {saving
              ? <ActivityIndicator size="small" color="#fff" />
              : <Text style={cs.saveText}>{tr('common.save')}</Text>}
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const ART_SIZE = 44;

const cs = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.32)' },
  sheet: {
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: 28, borderTopRightRadius: 28,
    paddingTop: space.md, paddingBottom: 36,
    maxHeight: '85%',
  },
  handle: {
    width: 40, height: 4, borderRadius: 2,
    backgroundColor: color.haze, alignSelf: 'center', marginBottom: space.md,
  },
  title: {
    ...t.bodyStrong, color: color.ink, fontSize: 17, fontWeight: '700',
    textAlign: 'center',
  },
  subtitle: {
    ...t.small, color: color.mute, textAlign: 'center',
    marginTop: 4, lineHeight: 17, paddingHorizontal: space.xl,
  },
  scrollArea: { marginTop: space.md },
  scrollContent: { paddingHorizontal: space.lg, paddingBottom: space.lg },

  sectionHeader: {
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.haze,
    marginBottom: 2,
  },
  sectionLabel: {
    fontSize: 9, fontWeight: '700', letterSpacing: 1.1,
    color: color.mute, fontFamily: 'Courier',
  },

  /* Draggable selected rows */
  selectedRow: {
    position: 'absolute', left: 0, right: 0, height: ROW_HEIGHT,
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.paperRaised,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.haze,
  },
  draggingRow: {
    zIndex: 10, elevation: 6,
    shadowColor: color.ink, shadowOpacity: 0.14, shadowRadius: 10,
  },

  /* Unselected picker rows */
  unselectedRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    height: ROW_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.haze,
  },
  unselectedRowDimmed: { opacity: 0.4 },

  artFrame: {
    width: ART_SIZE, height: ART_SIZE,
    borderRadius: ART_SIZE / 6, overflow: 'hidden',
    backgroundColor: color.haze, position: 'relative', flexShrink: 0,
  },
  artImg: { width: ART_SIZE, height: ART_SIZE },
  rarityDot: {
    position: 'absolute', bottom: 3, end: 3,
    width: dot.s7, height: dot.s7, borderRadius: dot.s7 / 2,
    borderWidth: 1.5, borderColor: '#fff',
  },
  rowInfo: { flex: 1, minWidth: 0 },
  rowName: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  rowMeta: { ...t.small, color: color.mute, fontSize: 11, marginTop: 1 },

  checkBox: {
    width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2,
    backgroundColor: color.signal,
    alignItems: 'center', justifyContent: 'center',
    flexShrink: 0,
  },
  emptyCheck: {
    width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2,
    borderWidth: 1.5, borderColor: color.haze,
    flexShrink: 0,
  },
  grip: { paddingVertical: 14, paddingStart: 8, paddingEnd: 4, flexShrink: 0 },

  footer: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    paddingHorizontal: space.lg, paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.haze,
  },
  cancelBtn: {
    paddingHorizontal: space.lg, paddingVertical: 13,
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze,
  },
  cancelText: { ...t.bodyStrong, color: color.mute, fontWeight: '600' },
  saveBtn: {
    flex: 1, paddingHorizontal: space.xs, backgroundColor: color.ink,
    borderRadius: radius.pill, paddingVertical: 13, alignItems: 'center',
  },
  saveText: { ...t.bodyStrong, textAlign: 'center', color: color.paperRaised, fontWeight: '700' },
});
