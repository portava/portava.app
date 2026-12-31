/**
 * AiRepresentationLabel — small disclosure pill shown over or beneath images
 * that are AI-generated place representations.
 *
 * Render only when `resolved.isRepresentation === true` (i.e. the resolver
 * chose an ai_generated source over every other candidate).
 *
 * Tapping opens a brief informational sheet explaining that the image is an
 * AI-generated impression, not a photograph of the actual venue.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { Sparkles, X, Info } from 'lucide-react-native';
import { radius, space } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { choice, field, sheet } from '../ui/formKit.tsx';

interface Props {
  /** Extra styles for positioning (e.g. absolute bottom-left corner). */
  style?: object;
  testID?: string;
}

export function AiRepresentationLabel({ style, testID }: Props) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        style={[s.pill, style]}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="AI-generated representation. Tap to learn more."
        testID={testID ?? 'ai-representation-label'}
      >
        <Sparkles size={14} strokeWidth={2.3} color={brand.ink} />
        <Text style={s.pillText}>AI representation</Text>
        <Info size={14} strokeWidth={2.3} color={brand.ink} />
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <Pressable accessible={false} style={s.backdrop} onPress={() => setOpen(false)} />
        <View style={s.sheet} testID="ai-representation-sheet">
          <View style={s.sheetHead}>
            <Text accessibilityRole="header" style={sheet.title}>AI-generated representation</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close AI image information" onPress={() => setOpen(false)} style={({ pressed }) => [sheet.close, pressed && choice.pressed]} hitSlop={8}>
              <X size={21} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
          </View>
          <Text style={s.sheetBody}>
            This image is an AI-generated artistic impression of the venue based on its
            name and category. It is not a photograph of the actual location. Real
            photos may look different from this representation.
          </Text>
          <Text style={s.sheetNote}>
            Photos uploaded by hosts or sourced from venue providers are labelled
            separately and are never confused with AI representations.
          </Text>
        </View>
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  // Solid, so that it can be read on every picture: this is a disclosure and not an ornament.
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start',
    backgroundColor: brand.paper, paddingHorizontal: 11, paddingVertical: 6, borderRadius: radius.pill,
  },
  pillText: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.15, color: brand.ink, flexShrink: 1 },

  // ── Modal ───────────────────────────────────────────────────────────────────
  backdrop: { ...sheet.shade },
  sheet: {
    position: 'absolute', left: space.md, right: space.md, bottom: 40, maxWidth: 520, marginHorizontal: 'auto',
    backgroundColor: brand.paper, borderRadius: corner.card, padding: 20, gap: space.md,
  },
  sheetHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  sheetBody: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  sheetNote: { ...field.hint },
});
