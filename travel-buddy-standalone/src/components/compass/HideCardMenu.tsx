/**
 * The ⋯ button of a suggested card that has no other menu: "Hide this category"
 * and "Mute #topic". Nothing is drawn for a card without either. Undo is in the
 * toast at the root, because the card is gone by then.
 */
import React, { useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { SheetEnd, SheetHandle, SheetHeader, SheetRow, sheetLook } from '../ui/SheetParts.tsx';
import { BellOff, EyeOff, MoreHorizontal } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { icon } from '../../theme/tokens.ts';
import { useMenuFocusReturn } from '../../hooks/useMenuFocusReturn.ts';
import { holdAnnouncements, holdForWindowReturn } from '../interaction/menuAnnouncements.ts';
import { useHideRows, type HideRow } from './useHideRows.ts';
import type { HideableCard } from '../../services/hiddenChoices.ts';

const focusReturn = { onSchedule: holdForWindowReturn };

interface Props { card: HideableCard; label?: string; style?: StyleProp<ViewStyle>; /** Drawn around the icon; the area to tap is larger. */ face?: StyleProp<ViewStyle>; tint?: string }

export function HideCardMenu(props: Props) {
  const { rows } = useHideRows(props.card, false);
  return rows.length > 0 ? <Menu {...props} /> : null;
}

function Menu({ card, label = 'Hide category or mute topic', style, face, tint = brand.secondary }: Props) {
  const [open, setOpen] = useState(false);
  const { rows, choosing } = useHideRows(card, open);
  const focus = useMenuFocusReturn(open, focusReturn);
  const close = () => { holdAnnouncements(); focus.request(); setOpen(false); };
  const choose = (row: HideRow) => {
    if (row.choose) { row.choose(); return; }
    setOpen(false);
    void row.hide!();
  };
  return (
    <>
      <Pressable ref={focus.opener} style={[s.trigger, style]} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={label}>
        <View style={face}><MoreHorizontal size={icon.s20} color={tint} strokeWidth={2.2} /></View>
      </Pressable>
      <Modal visible={open} transparent animationType={Platform.OS === 'android' ? 'fade' : 'slide'} onRequestClose={close}
        onDismiss={() => { holdAnnouncements(); focus.onDismiss(); }}>
        <Pressable accessible={false} style={sheetLook.scrimAround} onPress={close} onAccessibilityEscape={close}>
          <View style={[sheetLook.page, s.sheet]}>
            <SheetHandle />
            <SheetHeader title={choosing ? 'Mute a topic' : 'Hide or mute'} onClose={close} closeLabel="Cancel" />
            <ScrollView style={s.rows} showsVerticalScrollIndicator={false}>
              {rows.map((row) => (
                <SheetRow key={row.key} icon={row.key === 'hide-category' ? EyeOff : BellOff} label={row.label} onPress={() => choose(row)} />
              ))}
            </ScrollView>
            <SheetEnd />
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  // Its real size, not hitSlop: Android gives a hitSlop no room outside the parent.
  trigger: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sheet: { maxHeight: '75%' },
  rows: { flexGrow: 0, flexShrink: 1 },
});
