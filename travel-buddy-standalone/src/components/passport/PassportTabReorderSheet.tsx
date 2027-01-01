/**
 * PassportTabReorderSheet — drag-to-reorder the five Passport content tabs.
 *
 * Shows a live preview of the tab bar as the user reorders.
 * Each row has a drag grip (pan responder) plus Move Left / Move Right
 * buttons for full keyboard/accessibility support.
 * Saves via PATCH /me/profile (passportTabOrder). "Reset" restores
 * canonical order (persists null).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, Animated,
  PanResponder, ActivityIndicator, Alert, ScrollView,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { GripVertical, RotateCcw, ChevronLeft, ChevronRight } from 'lucide-react-native';
import { updateMyProfile } from '../../services/profile.ts';
import {
  CANONICAL_TAB_ORDER, TAB_LABELS, isCanonicalTabOrder, resolveTabOrder,
  type PassportTabKey,
} from './passportTabs.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { PassportReorderRowIndex } from './PassportReorderRowIndex.tsx'; import { errorCopy } from '../../lib/errorCopy.ts';

const ROW_HEIGHT = 56;

interface Props {
  visible: boolean;
  initialOrder: string[] | null | undefined;
  onClose: () => void;
  /** Called with the saved order after a successful save. */
  onSaved: (order: PassportTabKey[]) => void;
}

export function PassportTabReorderSheet({ visible, initialOrder, onClose, onSaved }: Props) {
  const [order, setOrder] = useState<PassportTabKey[]>(() => resolveTabOrder(initialOrder));
  const [dragKey, setDragKey] = useState<PassportTabKey | null>(null);
  const [saving, setSaving] = useState(false);
  const dragY = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) setOrder(resolveTabOrder(initialOrder));
  }, [visible, initialOrder]);

  // Refs so PanResponder always sees fresh state.
  const orderRef = useRef(order);
  orderRef.current = order;
  const dragKeyRef = useRef(dragKey);
  dragKeyRef.current = dragKey;
  const startIndexRef = useRef(0);
  const dyOffsetRef = useRef(0);

  const beginDrag = useCallback((key: PassportTabKey) => {
    startIndexRef.current = orderRef.current.indexOf(key);
    dragY.setValue(0);
    setDragKey(key);
  }, [dragY]);

  const endDrag = useCallback(() => {
    setDragKey(null);
    dragY.setValue(0);
  }, [dragY]);

  const makeResponder = useCallback((key: PassportTabKey) =>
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

  const moveTab = useCallback((key: PassportTabKey, direction: -1 | 1) => {
    setOrder((prev) => {
      const idx = prev.indexOf(key);
      const next = [...prev];
      const target = idx + direction;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  }, []);

  const handleReset = useCallback(() => {
    setOrder([...CANONICAL_TAB_ORDER]);
  }, []);

  const handleSave = useCallback(async () => {
    setSaving(true);
    const canonical = isCanonicalTabOrder(order);
    const res = await updateMyProfile({ passportTabOrder: canonical ? null : order });
    setSaving(false);
    if (!res.ok) {
      Alert.alert('Could not save tab order', errorCopy(res.message, 'Please try again.'));
      return;
    }
    onSaved(order);
    onClose();
  }, [order, onSaved, onClose]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={rs.overlay} onPress={onClose} />
      <View style={rs.sheet}>
        <View style={rs.handle} />
        <Text style={rs.title}>Arrange your tabs</Text>
        <Text style={rs.subtitle}>
          Drag or use the arrows to choose the order visitors see your Passport content in.
        </Text>

        {/* ── Live tab bar preview ── */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={rs.preview}
          contentContainerStyle={rs.previewContent}
        >
          {order.map((key, i) => (
            <View key={key} style={[rs.previewTab, i === 0 && rs.previewTabActive]}>
              <Text style={[rs.previewTabText, i === 0 && rs.previewTabTextActive]}>{TAB_LABELS[key]}</Text>
            </View>
          ))}
        </ScrollView>

        {/* ── Drag rows ── */}
        <View style={{ height: ROW_HEIGHT * order.length, marginTop: 14 }}>
          {order.map((key, index) => {
            const isDragging = dragKey === key;
            return (
              <Animated.View
                key={key}
                style={[
                  rs.row,
                  { top: index * ROW_HEIGHT },
                  isDragging && {
                    transform: [{ translateY: dragY }],
                    zIndex: 10, elevation: 6,
                    shadowColor: brand.ink, shadowOpacity: 0.18, shadowRadius: 10,
                    backgroundColor: brand.tint,
                  },
                ]}
              >
                <PassportReorderRowIndex index={index} />
                <Text style={rs.rowLabel}>{TAB_LABELS[key]}</Text>

                {/* Accessible move buttons */}
                <Pressable accessibilityRole="button"
                  style={rs.arrowBtn}
                  onPress={() => moveTab(key, -1)}
                  disabled={index === 0}
                  hitSlop={{ top: 8, right: 0, bottom: 8, left: 20 }}
                  accessibilityLabel={`Move ${TAB_LABELS[key]} left`}
                >
                  <ChevronLeft size={16} strokeWidth={2.4} color={index === 0 ? brand.line : brand.ink} />
                </Pressable>
                <Pressable accessibilityRole="button"
                  style={rs.arrowBtn}
                  onPress={() => moveTab(key, 1)}
                  disabled={index === order.length - 1}
                  hitSlop={{ top: 8, right: 8, bottom: 8, left: 6 }}
                  accessibilityLabel={`Move ${TAB_LABELS[key]} right`}
                >
                  <ChevronRight size={16} strokeWidth={2.4} color={index === order.length - 1 ? brand.line : brand.ink} />
                </Pressable>

                {/* Drag grip */}
                <View
                  {...makeResponder(key).panHandlers}
                  style={rs.grip}
                  accessibilityLabel={`Drag to reorder ${TAB_LABELS[key]}`}
                >
                  <GripVertical size={20} color={brand.secondary} />
                </View>
              </Animated.View>
            );
          })}
        </View>

        <View style={rs.footer}>
          <Pressable accessibilityRole="button" style={rs.resetBtn} onPress={handleReset} disabled={saving}>
            <RotateCcw size={17} strokeWidth={2.2} color={brand.ink} />
            <Text style={rs.resetText}>Reset</Text>
          </Pressable>
          <Pressable
            style={[rs.saveBtn, saving && { opacity: 0.6 }]}
            onPress={handleSave}
            disabled={saving}
            accessibilityRole="button"
            accessibilityLabel="Save tab order" accessibilityState={{ busy: saving }}
          >
            {saving
              ? <ActivityIndicator size="small" color={brand.ink} />
              : <Text style={rs.saveText}>Save order</Text>}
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

  // Live preview
  preview: { marginTop: 18, marginHorizontal: -16 },
  previewContent: { flexDirection: 'row', paddingHorizontal: 16, gap: 6 },
  previewTab: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 15, borderRadius: 20, backgroundColor: brand.soft },
  previewTabActive: { backgroundColor: brand.ink },
  previewTabText: { ...voice.button, fontSize: 15, color: brand.ink },
  previewTabTextActive: { color: brand.paper },

  // Drag rows
  row: {
    position: 'absolute', left: 0, right: 0, height: ROW_HEIGHT,
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 6,
    borderBottomWidth: 1, borderBottomColor: brand.line,
    backgroundColor: brand.paper,
  },

  rowLabel: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.ink, flex: 1, marginLeft: 4 },
  arrowBtn: {
    paddingVertical: 10, paddingHorizontal: 4,
  },
  grip: { paddingVertical: 14, paddingLeft: 8, paddingRight: 0 },

  // Footer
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
