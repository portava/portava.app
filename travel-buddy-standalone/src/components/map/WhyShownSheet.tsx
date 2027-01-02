/**
 * WhyShownSheet — the §9 "WHY PORTAVA SAYS THIS" panel.
 *
 * Spec §9: "Every meaningful live claim should support a Why? interaction. This
 * is critical to making Portava intelligence trustworthy and replayable."
 *
 * The panel is deliberately boring: a heading, the evidence bullets, when the
 * evidence was last updated, and the certainty band. That is the whole §9
 * example, and nothing else belongs here — an action button would turn an
 * explanation into a pitch.
 *
 * All of the wording is resolved by `buildWhyPanel` in the pure truth module,
 * so what this file renders is exactly what the node:test suite asserts. In
 * particular this component NEVER composes an evidence line itself: if the
 * object carries no evidence, the panel says so.
 *
 * Bottom sheet, dismissible by backdrop tap, hardware back and an explicit
 * close button. Dark-mode first (§4).
 */
import React from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { dot, space } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { mapInk } from './mapLook.ts';
import { MAP_SHEET_PAD, MapSheetGrip, MapSheetHeader, mapSheet } from './MapSheetParts.tsx';
import { buildWhyPanel } from '../../features/map/truth/liveTruth.ts';
import { ConfidenceIndicator } from './ConfidenceIndicator.tsx';
import { FreshnessBadge } from './FreshnessBadge.tsx';
import type { MapObject } from '../../types/mapObjects.ts';

/** The panel's name comes from the truth module in capitals; here it is a line of large print like every other name. */
const inPrint = (title: string) => title.charAt(0) + title.slice(1).toLowerCase().replace(/\brumazi\b/, 'Rumazi');

export interface WhyShownSheetProps {
  visible: boolean;
  /** The object whose claim is being explained. */
  object: MapObject | null | undefined;
  onClose: () => void;
  /** Injectable clock, so relative wording is deterministic in tests. */
  now?: Date | number;
}

export function WhyShownSheet({ visible, object, onClose, now }: WhyShownSheetProps) {
  'use no memo'; const insets = useSafeAreaInsets();
  const model = buildWhyPanel(object, now);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable
        style={mapSheet.scrim}
        onPress={onClose} onAccessibilityTap={onClose}
        accessibilityLabel="Dismiss explanation"
        accessibilityRole="button"
      />

      <View style={s.foot} pointerEvents="box-none">
        <View style={[mapSheet.page, s.sheet, { paddingBottom: insets.bottom + space.lg }]}>
          <MapSheetGrip />
          <MapSheetHeader title={inPrint(model.title)} subtitle={object?.title} onClose={onClose} />

          {object ? (
            <View style={s.badgeRow}>
              <FreshnessBadge object={object} now={now} />
            </View>
          ) : null}

          <ScrollView
            style={s.list}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
          >
            {model.lines.map((line, i) => (
              <View key={line.ref ?? `${i}-${line.text}`} style={s.lineRow}>
                <View style={s.bullet} />
                <Text style={s.lineText}>{line.text}</Text>
              </View>
            ))}
          </ScrollView>

          <View style={s.footer}>
            {model.updated ? <Text style={mapSheet.text}>{model.updated}</Text> : null}
            <ConfidenceIndicator confidence={model.confidence} prefixLabel />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  foot: { flex: 1, justifyContent: 'flex-end' },
  sheet: { maxHeight: '88%' },
  badgeRow: { paddingHorizontal: MAP_SHEET_PAD, paddingBottom: 4 },
  list: { flexGrow: 0, marginTop: 12 },
  listContent: { paddingHorizontal: MAP_SHEET_PAD, gap: 12, paddingBottom: 18 },
  lineRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 13 },
  bullet: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: brand.orange, marginTop: 8, flexShrink: 0 },
  lineText: { fontSize: 17, lineHeight: 24, fontWeight: '600', letterSpacing: -0.3, color: mapInk.words, flex: 1 },
  footer: { borderTopWidth: 1, borderTopColor: mapChrome.hairlineStrong, marginHorizontal: MAP_SHEET_PAD, paddingTop: 16, gap: 10 },
});
