/**
 * The look of the pages on which a creator decides about captions, AI audio
 * and image suggestions: calm words, one box to agree, one main button, and
 * what takes something back at the end. The words themselves stay with each page.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { radius, space } from '../../theme/tokens.ts';

/** The box of a permission: empty with a clear ring, or ink with a check. */
export function AgreeMark({ on }: { on: boolean }) {
  return <View style={[look.box, on && look.boxOn]}>{on ? <Check size={16} color={brand.paper} strokeWidth={3} /> : null}</View>;
}

export const look = StyleSheet.create({
  sheet: { padding: space.xl, paddingTop: 60, paddingBottom: 40, gap: space.lg, backgroundColor: brand.paper, flexGrow: 1, width: '100%', maxWidth: 640, alignSelf: 'center' },
  title: { ...voice.section, color: brand.ink },
  copy: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  help: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  /** What the page says right now: a permission asked for, refused, or done. */
  state: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, backgroundColor: brand.soft, borderRadius: 18, padding: space.lg, overflow: 'hidden' },
  // fields
  field: { minHeight: 52, borderRadius: 18, paddingHorizontal: space.lg, paddingVertical: 12, backgroundColor: brand.soft, color: brand.ink, fontSize: 17 },
  long: { minHeight: 220, borderRadius: 18, padding: space.lg, backgroundColor: brand.soft, color: brand.ink, fontSize: 16, lineHeight: 23 },
  // the permission
  agree: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, minHeight: 52, paddingVertical: space.md },
  agreeText: { flex: 1, fontSize: 16, lineHeight: 23, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  box: { width: 26, height: 26, borderRadius: 8, borderWidth: 2, borderColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: brand.ink },
  // buttons
  main: { minHeight: 54, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, paddingHorizontal: space.xl, paddingVertical: 12, backgroundColor: brand.orange },
  mainText: { ...voice.button, color: brand.ink, textAlign: 'center' },
  quiet: { minHeight: 50, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, paddingHorizontal: space.xl, paddingVertical: 12, backgroundColor: brand.soft },
  quietText: { ...voice.button, color: brand.ink, textAlign: 'center' },
  dangerText: { ...voice.button, color: brand.strong, textAlign: 'center' },
  chosen: { backgroundColor: brand.ink },
  chosenText: { color: brand.paper },
  off: { opacity: 0.45 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});
