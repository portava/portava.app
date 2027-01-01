/**
 * WhyThisSheet — "Why am I seeing this?" bottom sheet for Watch/Gems items.
 *
 * Reads `item.compassExplanation` (a pre-computed label baked into the
 * feed item at delivery time) when available. Falls back to a simplified
 * human-readable message if the field is absent.
 *
 * The sheet is purely informational — no actions beyond dismissal.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { SHEET_PAD, SheetEnd, SheetHandle, SheetHeader, sheetLook } from '../ui/SheetParts.tsx';
import { brand } from '../../theme/brand.ts';
import { space } from '../../theme/tokens.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface WhyThisSheetProps {
  visible: boolean;
  /** Human-readable explanation string from the feed item. */
  explanation: string | null | undefined;
  onClose: () => void; /** Replaces the footnote on a surface whose ranker reads different signals: the footnote must be true of the list it explains (§47). */ footnote?: string;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function WhyThisSheet({ visible, explanation, onClose, footnote }: WhyThisSheetProps) {
  const displayText =
    explanation?.trim() ||
    'This appeared because it matches your travel preferences and recent activity.';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />

      <View style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}>
        <SheetHandle />
        <SheetHeader title="Why am I seeing this?" onClose={onClose} />
        <ScrollView style={s.body} contentContainerStyle={s.words} showsVerticalScrollIndicator={false} bounces={false}>
          <Text style={s.why}>{displayText}</Text>
          <Text style={s.footnote}>{footnote ?? (<>
            Your feed is shaped by your travel interests, the places you've explored, and creators you engage with. We never use your exact location to rank content.
          </>)}</Text>
        </ScrollView>
        <SheetEnd min={space.xl} />
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  sheet: { maxHeight: '80%' },
  body: { flexGrow: 0, flexShrink: 1 },
  words: { paddingHorizontal: SHEET_PAD, gap: space.lg },
  why: { fontSize: 18, lineHeight: 26, fontWeight: '600', letterSpacing: -0.35, color: brand.ink },
  footnote: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
});
