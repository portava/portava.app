/**
 * The dot in the middle of the full map, and below it, in one column, the zoom buttons and the panel that protects the
 * area under the dot. The column never reaches the dot: when large text needs more room than there is, the text
 * scrolls. The buttons keep their size, so somebody who cannot pinch the map can still come close enough.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { icon } from '../../theme/tokens.ts'; import { brand, corner, voice } from '../../theme/brand.ts'; import { mapChrome } from '../../theme/mapChrome.ts'; import { mapInk, mapLook } from './mapLook.ts';
import type { ProtectNeeds } from '../../hooks/useProtectArea.ts';
import type { ProtectedCategory } from '../../services/mapPrivacy.ts';
import { MapFloatingControls, type MapFloatingControlsProps } from './MapFloatingControls.tsx';

const GAP = 8;
const DOT = icon.s16;
/** At the very bottom the map has its line of numbers and its "Center map on my location" button, 44 high and 14 up. */
const MAP_FOOT = 14 + 44 + GAP;

export function ProtectAreaPanel({ category, needs, placeKnown, busy, onProtect, cameraRef, zoom }: {
  category: ProtectedCategory;
  needs: ProtectNeeds;
  /** Whether the map opens on a place, or on the whole world. */
  placeKnown: boolean;
  busy: boolean;
  onProtect: () => void;
} & Pick<MapFloatingControlsProps, 'cameraRef' | 'zoom'>) {
  const insets = useSafeAreaInsets();
  const missing = needs === null ? null : needs === 'zoom' ? 'Zoom in closer' : needs === 'map' && !placeKnown ? 'Move the map first' : 'Waiting for map…';
  return (
    <View style={s.page} pointerEvents="box-none">
      <View pointerEvents="none" style={s.dot} />
      <View style={[s.column, { bottom: Math.max(insets.bottom + GAP, MAP_FOOT) }]} pointerEvents="box-none">
        <MapFloatingControls inRow cameraRef={cameraRef} zoom={zoom} />
        <View style={s.panel}>
          <ScrollView keyboardShouldPersistTaps="handled" style={s.text} contentContainerStyle={s.textInside}>
            <Text style={s.title}>Protect your {category} area</Text>
            <Text style={s.label}>Move the map under the dot. We protect a 1.5 km radius around the rounded center.</Text>
          </ScrollView>
          <Pressable accessibilityRole="button" accessibilityLabel="Protect this area" accessibilityHint={missing ?? undefined}
            accessibilityState={{ busy, disabled: busy || !!missing }} disabled={busy || !!missing} style={({ pressed }) => [s.button, !!missing && s.buttonOff, pressed && mapLook.pressed]} onPress={onProtect}>
            <Text style={[s.buttonText, !!missing && s.buttonTextOff]} maxFontSizeMultiplier={2}>{busy ? 'Saving…' : missing ?? 'Protect this area'}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  page: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 25 }, // in front of the card of nearby places (10) and the zoom buttons (20)
  dot: {
    position: 'absolute', left: '50%', top: '50%', marginLeft: -DOT / 2, marginTop: -DOT / 2,
    width: DOT, height: DOT, borderRadius: DOT / 2, borderWidth: 3, borderColor: mapInk.words, backgroundColor: brand.orange,
  },
  column: { position: 'absolute', top: '50%', marginTop: DOT / 2 + GAP, left: 0, right: 0, justifyContent: 'flex-end', alignItems: 'center', gap: GAP },
  panel: {
    flexShrink: 1, width: '94%', maxWidth: 420, gap: 14, padding: 18,
    borderRadius: corner.card, borderWidth: 1, borderColor: mapChrome.hairlineStrong, backgroundColor: mapChrome.surface,
  },
  text: { flexGrow: 0, flexShrink: 1, alignSelf: 'stretch' },
  textInside: { gap: 4 },
  title: { ...voice.card, color: mapInk.words },
  label: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: mapInk.quiet },
  button: { flexShrink: 0, minHeight: 54, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20, paddingVertical: 10, borderRadius: 999, backgroundColor: brand.orange },
  /** Something is missing yet, and the button says what: readable, and plainly no button to press. */
  buttonOff: { backgroundColor: mapChrome.surfaceInset },
  buttonText: { ...voice.button, color: brand.ink, textAlign: 'center' },
  buttonTextOff: { color: mapInk.words },
});
