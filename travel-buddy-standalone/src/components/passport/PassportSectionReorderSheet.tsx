/**
 * PassportSectionReorderSheet — drag-to-reorder the owner's passport sections,
 * with per-section visibility toggles (eye / eye-off).
 *
 * Each row has move buttons and keeps the drag gesture on its grip.
 * Saves via PATCH /me/profile (passportSectionOrder + passportHiddenSections).
 * "Reset" restores canonical order and clears all hidden sections (persists null).
 *
 * The 'identity' row never shows an eye icon — it cannot be hidden.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, Animated, PanResponder, ActivityIndicator, Alert,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { useSession } from '../../context/SessionContext.tsx';
import { PassportSectionControls } from './PassportSectionControls.tsx';
import { RotateCcw } from 'lucide-react-native';
import { updateMyProfile } from '../../services/profile.ts';
import {
  CANONICAL_SECTION_ORDER, SECTION_LABELS, isCanonicalOrder, moveSection, resolveSectionOrder,
  resolveHiddenSections,
  type PassportSectionKey,
} from './passportSections.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { PassportReorderRowIndex } from './PassportReorderRowIndex.tsx'; import { errorCopy } from '../../lib/errorCopy.ts';

const ROW_HEIGHT = 56;

interface Props {
  visible: boolean;
  initialOrder: string[] | null | undefined;
  /** Current hidden sections so the sheet opens in the right state. */
  initialHidden?: string[] | null;
  onClose: () => void;
  /** Called with the saved order and hidden set after a successful save. */
  onSaved: (order: PassportSectionKey[], hidden: PassportSectionKey[]) => void;
}

export function PassportSectionReorderSheet(props: Props) {
  const { userId } = useSession();
  // A draft belongs to one opening and one traveler. Reconstructed arrays on a
  // parent refresh must not silently erase the order while it is being edited.
  if (!props.visible || !userId) return null;
  return <SectionEditor key={userId} {...props} ownerId={userId} />;
}

function SectionEditor({ visible, initialOrder, initialHidden, onClose, onSaved, ownerId }: Props & { ownerId: string }) {
  const [order, setOrder] = useState<PassportSectionKey[]>(() => resolveSectionOrder(initialOrder));
  const [hidden, setHidden] = useState<Set<PassportSectionKey>>(() => resolveHiddenSections(initialHidden));
  const [dragKey, setDragKey] = useState<PassportSectionKey | null>(null);
  const [saving, setSaving] = useState(false);
  const dragY = useRef(new Animated.Value(0)).current;
  const submitting = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const locked = saving;
  const dismiss = () => { if (!submitting.current) onClose(); };

  // Refs so the PanResponder always sees fresh state.
  const orderRef = useRef(order);
  orderRef.current = order;
  const dragKeyRef = useRef(dragKey);
  dragKeyRef.current = dragKey;
  const startIndexRef = useRef(0);

  const beginDrag = useCallback((key: PassportSectionKey) => {
    startIndexRef.current = orderRef.current.indexOf(key);
    dragY.setValue(0);
    setDragKey(key);
  }, [dragY]);

  const endDrag = useCallback(() => {
    setDragKey(null);
    dragY.setValue(0);
  }, [dragY]);

  // Rebase handling: PanResponder gives cumulative dy, so track an offset.
  const dyOffsetRef = useRef(0);

  const makeResponder = useCallback((key: PassportSectionKey) =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 4,
      onPanResponderGrant: () => {
        dyOffsetRef.current = 0;
        beginDrag(key);
      },
      onPanResponderMove: (_e, g) => {
        const key2 = dragKeyRef.current;
        if (!key2) return;
        const dy = g.dy - dyOffsetRef.current;
        dragY.setValue(dy);
        const current = orderRef.current;
        const fromIndex = current.indexOf(key2);
        const targetIndex = Math.min(
          current.length - 1,
          Math.max(0, fromIndex + Math.round(dy / ROW_HEIGHT)),
        );
        if (targetIndex !== fromIndex) {
          const next = current.filter((k) => k !== key2);
          next.splice(targetIndex, 0, key2);
          setOrder(next);
          dyOffsetRef.current += (targetIndex - fromIndex) * ROW_HEIGHT;
          dragY.setValue(g.dy - dyOffsetRef.current);
        }
      },
      onPanResponderRelease: endDrag,
      onPanResponderTerminate: endDrag,
    }), [beginDrag, endDrag, dragY]);

  const toggleHidden = useCallback((key: PassportSectionKey) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleReset = useCallback(() => {
    setOrder([...CANONICAL_SECTION_ORDER]);
    setHidden(new Set());
  }, []);

  const handleSave = useCallback(async () => {
    if (locked || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    const canonical = isCanonicalOrder(order);
    const hiddenArr = Array.from(hidden) as PassportSectionKey[];
    const res = await updateMyProfile({
      passportSectionOrder: canonical ? null : order,
      passportHiddenSections: hiddenArr.length === 0 ? null : hiddenArr,
    }, ownerId);
    if (!active.current) return;
    submitting.current = false;
    setSaving(false);
    if (!res.ok) {
      Alert.alert('Could not save layout', errorCopy(res.message, 'Please try again.'));
      return;
    }
    onSaved(order, hiddenArr);
    onClose();
  }, [order, hidden, ownerId, onSaved, onClose, locked]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={dismiss}>
      <Pressable style={rs.overlay} onPress={dismiss} disabled={saving}
        accessibilityLabel="Close passport layout" accessibilityRole="button" />
      <View style={rs.sheet}>
        <View style={rs.handle} />
        <Text style={rs.title}>Arrange your passport</Text>
        <Text style={rs.subtitle}>
          Use the arrows or drag to reorder. Tap the eye to show or hide a section. Visitors always see the classic layout.
        </Text>

        <View style={{ height: ROW_HEIGHT * order.length, marginTop: 14 }}>
          {order.map((key, index) => {
            const isDragging = dragKey === key;
            const isHidden = hidden.has(key);
            return (
              <Animated.View
                key={key}
                style={[
                  rs.row,
                  { top: index * ROW_HEIGHT },
                  isHidden && rs.rowHidden,
                  isDragging && {
                    transform: [{ translateY: dragY }],
                    zIndex: 10, elevation: 6,
                    shadowColor: brand.ink, shadowOpacity: 0.18, shadowRadius: 10,
                    backgroundColor: brand.tint,
                  },
                ]}
              >
                <PassportReorderRowIndex index={index} />
                <Text style={[rs.rowLabel, isHidden && rs.rowLabelHidden]}>
                  {SECTION_LABELS[key]}{isHidden ? ' (Hidden)' : ''}
                </Text>
                <PassportSectionControls
                  section={key}
                  index={index}
                  count={order.length}
                  hidden={isHidden}
                  locked={locked}
                  dragging={dragKey !== null}
                  onToggle={() => toggleHidden(key)}
                  onMove={direction => setOrder(current => moveSection(current, key, direction))}
                  panHandlers={makeResponder(key).panHandlers}
                />
              </Animated.View>
            );
          })}
        </View>

        <View style={rs.footer}>
          <Pressable style={rs.resetBtn} onPress={handleReset} disabled={saving}
            accessibilityRole="button" accessibilityLabel="Reset to classic layout">
            <RotateCcw size={17} strokeWidth={2.2} color={brand.ink} />
            <Text style={rs.resetText}>Reset</Text>
          </Pressable>
          <Pressable
            style={[rs.saveBtn, saving && { opacity: 0.6 }]}
            onPress={handleSave}
            disabled={saving}
            accessibilityRole="button"
            accessibilityLabel="Save section order"
            accessibilityState={{ busy: saving, disabled: saving }}
          >
            {saving
              ? <ActivityIndicator size="small" color={brand.ink} />
              : <Text style={rs.saveText}>Save layout</Text>}
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const rs = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)' },
  sheet: {
    backgroundColor: brand.paper,
    borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card,
    paddingHorizontal: 16, paddingTop: 10, paddingBottom: 36,
  },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: brand.line, alignSelf: 'center', marginBottom: 18 },
  title: { ...voice.section, color: brand.ink, marginHorizontal: 6 },
  subtitle: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary, marginTop: 4, marginHorizontal: 6 },
  row: {
    position: 'absolute', left: 0, right: 0, height: ROW_HEIGHT,
    flexDirection: 'row', alignItems: 'center', gap: 2,
    paddingHorizontal: 6,
    borderBottomWidth: 1, borderBottomColor: brand.line,
    backgroundColor: brand.paper,
  },
  // The words and the crossed-out eye say that it is hidden; they still have to be read.
  rowHidden: { backgroundColor: brand.soft },

  rowLabel: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.ink, flex: 1, marginLeft: 8 },
  rowLabelHidden: { color: brand.secondary },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 20 },
  resetBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 54, paddingHorizontal: 20, paddingVertical: 14,
    borderRadius: 27, backgroundColor: brand.soft,
  },
  resetText: { ...voice.button, color: brand.ink },
  saveBtn: {
    flex: 1, minHeight: 54, backgroundColor: brand.orange, borderRadius: 27,
    paddingHorizontal: 16, paddingVertical: 14, alignItems: 'center', justifyContent: 'center',
  },
  saveText: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.ink },
});
