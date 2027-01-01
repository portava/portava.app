/** A stamp without a picture of its own: its name in heavy letters inside a dashed rule, on ink or on orange. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { brand, voice } from '../../theme/brand.ts';

/** A place is struck in ink. What a person did (met safely, hosted, found) is struck in orange. */
export function StampPlate({ label, sublabel, size, place }: { label: string; sublabel?: string | null; size: number; place: boolean }) {
  const print = place ? brand.paper : brand.ink;
  // The longest word sets the size: a name breaks between its words, never inside one.
  const longest = Math.max(1, ...label.split(/\s+/).map(word => word.length));
  const fontSize = Math.max(11, Math.min(size / 5.2, (size - 26) / (longest * 0.66)));
  // On a small plate the line under the name would be cut in the middle. The place stands beside such a plate anyway.
  const under = sublabel && sublabel.length * 6.4 <= size - 24 ? sublabel : null;
  return (
    <View style={[s.plate, { width: size, height: size, backgroundColor: place ? brand.ink : brand.orange }]}>
      <View style={[s.rule, { borderColor: place ? brand.orange : brand.ink }]} />
      <Text style={[s.label, { color: print, fontSize, lineHeight: fontSize * 1.06 }]} numberOfLines={4} allowFontScaling={false}>{label}</Text>
      {under ? <Text style={[s.sub, { color: print }]} numberOfLines={1} allowFontScaling={false}>{under}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  plate: { borderRadius: 14, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', padding: 12, gap: 4 },
  rule: { position: 'absolute', top: 6, left: 6, right: 6, bottom: 6, borderRadius: 9, borderWidth: 1.5, borderStyle: 'dashed' },
  label: { fontWeight: '900', letterSpacing: -0.6, textAlign: 'center' },
  sub: { ...voice.print, textAlign: 'center' },
});
