/**
 * The ⋯ button of a suggested card that has no other menu: "Hide this category"
 * and "Mute #topic". Nothing is drawn for a card without either. Undo is in the
 * toast at the root, because the card is gone by then.
 */
import React, { useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { BellOff, EyeOff, MoreHorizontal } from 'lucide-react-native';
import { color, icon, radius, space, type as t } from '../../theme/tokens.ts';
import { useMenuFocusReturn } from '../../hooks/useMenuFocusReturn.ts';
import { holdAnnouncements, holdForWindowReturn } from '../interaction/menuAnnouncements.ts';
import { useHideRows, type HideRow } from './useHideRows.ts';
import type { HideableCard } from '../../services/hiddenChoices.ts'; import { tr } from '../../i18n/index.ts';

const focusReturn = { onSchedule: holdForWindowReturn };

interface Props { card: HideableCard; label?: string; style?: StyleProp<ViewStyle>; /** Drawn around the icon; the area to tap is larger. */ face?: StyleProp<ViewStyle>; tint?: string }

export function HideCardMenu(props: Props) {
  const { rows } = useHideRows(props.card, false);
  return rows.length > 0 ? <Menu {...props} /> : null;
}

function Menu({ card, label = tr('compass.hideCategoryOrMuteTopic'), style, face, tint = color.mute }: Props) {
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
        <View style={face}><MoreHorizontal size={icon.s16} color={tint} /></View>
      </Pressable>
      <Modal visible={open} transparent animationType={Platform.OS === 'android' ? 'fade' : 'slide'} onRequestClose={close}
        onDismiss={() => { holdAnnouncements(); focus.onDismiss(); }}>
        <Pressable accessible={false} style={s.backdrop} onPress={close} onAccessibilityEscape={close}>
          <View style={s.sheet}>
            <Text style={s.title}>{choosing ? tr('compass.muteATopic') : tr('compass.hideOrMute')}</Text>
            <ScrollView>
              {rows.map((row) => (
                <Pressable key={row.key} accessibilityRole="button" style={s.row} onPress={() => choose(row)}>
                  {row.key === 'hide-category' ? <EyeOff size={18} color={color.deep} /> : <BellOff size={18} color={color.deep} />}
                  <Text style={s.label}>{row.label}</Text>
                </Pressable>
              ))}
            </ScrollView>
            <Pressable accessibilityRole="button" style={s.cancel} onPress={close}><Text style={s.cancelText}>{tr('common.cancel')}</Text></Pressable>
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  // Its real size, not hitSlop: Android gives a hitSlop no room outside the parent.
  trigger: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: color.paper, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '70%',
    paddingTop: space.lg, paddingBottom: 32, paddingHorizontal: space.lg,
  },
  title: { ...t.bodyStrong, color: color.ink, marginBottom: space.md, textAlign: 'center' },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 14, borderRadius: radius.sm,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.haze,
  },
  label: { ...t.body, color: color.ink, flex: 1 },
  cancel: { marginTop: space.md, alignItems: 'center', paddingVertical: 12 },
  cancelText: { ...t.bodyStrong, color: color.mute },
});
