/**
 * TranslationSettingsSheet — per-thread translation preference bottom sheet.
 *
 * Opened from the Languages icon in any thread header.
 * Settings are persisted to AsyncStorage keyed by viewer and threadId and override the
 * user's global language preferences for that specific thread.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Modal } from './ui/Modal.tsx';
import { InkSwitch } from '../features/telegraph/ui/PageParts.tsx';
import { SHEET_PAD, SheetEnd, SheetHandle, SheetHeader, SheetRow, sheetLook } from './ui/SheetParts.tsx';
import { brand } from '../theme/brand.ts';
import { space } from '../theme/tokens.ts';
// Telegraph §16.2 — data saver, placed in the sheet a person is already in.
import { DataSaverRow } from '../features/telegraph/components/DataSaverRow.tsx';

interface Props {
  visible: boolean;
  autoTranslate: boolean;
  saveFailed?: boolean;
  showOriginalFirst: boolean;
  onChangeAutoTranslate: (v: boolean) => void;
  onChangeShowOriginalFirst: (v: boolean) => void;
  onClose: () => void;
}

export function TranslationSettingsSheet({
  visible,
  saveFailed,
  autoTranslate,
  showOriginalFirst,
  onChangeAutoTranslate,
  onChangeShowOriginalFirst,
  onClose,
}: Props) {
  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <Pressable accessible={false} style={sheetLook.scrim} onPress={onClose} />
      <View style={[sheetLook.page, sheetLook.pageAtFoot, ts.sheet]}>
        <SheetHandle />
        <SheetHeader
          title="Translation" onClose={onClose} closeLabel="Close translation settings"
          subtitle="Translation is set for this chat only. Choose your language in Settings, under Content Language."
        />
        <ScrollView style={ts.body} showsVerticalScrollIndicator={false}>
          {saveFailed && <Text accessibilityLiveRegion="polite" style={ts.failed}>Couldn’t save a setting on this device. It applies for this visit only.</Text>}
          <SheetRow
            label="Auto-translate messages" sub="Display incoming messages in your preferred language"
            trailing={<InkSwitch onPaper accessibilityLabel="Auto-translate messages" value={autoTranslate} onValueChange={onChangeAutoTranslate} />}
          />

          {/* Show original toggle — grayed out when auto-translate is off */}
          <SheetRow
            label="Show the original first" sub="You see what the sender wrote, and can switch to the translation"
            style={!autoTranslate && ts.off}
            trailing={<InkSwitch onPaper accessibilityLabel="Show the original first" value={showOriginalFirst} onValueChange={onChangeShowOriginalFirst} disabled={!autoTranslate} />}
          />

          {/*
            Telegraph §16.2 data saver. It lives here rather than in a settings
            screen because this sheet is where a person already is when they
            notice media eating their data — and because §17.4's ladder puts AI
            and media exactly where this thread's own controls are.
          */}
          <View style={ts.saver}><Text style={ts.reach}>For all your chats</Text><DataSaverRow /></View>
        </ScrollView>
        <SheetEnd />
      </View>
    </Modal>
  );
}

const ts = StyleSheet.create({
  sheet: { maxHeight: '90%' },
  body: { flexGrow: 0, flexShrink: 1 },
  off: { opacity: 0.45 },
  saver: { paddingHorizontal: SHEET_PAD, paddingTop: space.lg }, reach: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
  failed: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: brand.ink, paddingHorizontal: SHEET_PAD, paddingBottom: space.md },
});
