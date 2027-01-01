/** The first page of a passport that is on its way, at the size and in the places it will have. It lies over the cover. */
import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { brand, corner } from '../../theme/brand.ts';
import { COVER_LAP } from './PassportCover.tsx';

export function PassportWaitingPage() {
  return (
    <View style={s.page}>
      <View style={s.top}>
        <View style={s.portrait}>
          <ActivityIndicator color={brand.paper} accessible accessibilityLabel="Loading passport" />
        </View>
        <View style={s.fields}>
          <View style={[s.line, { width: '46%' }]} />
          <View style={[s.line, { width: '88%', height: 18 }]} />
          <View style={[s.line, { width: '38%', marginTop: 14 }]} />
          <View style={[s.line, { width: '64%', height: 18 }]} />
        </View>
      </View>
      <View style={[s.line, s.name]} />
      <View style={[s.line, s.name, { width: '52%', marginTop: 0 }]} />
    </View>
  );
}

const s = StyleSheet.create({
  page: { marginTop: -COVER_LAP, marginHorizontal: 16, padding: 20, paddingTop: 28, paddingBottom: 36, gap: 10, borderRadius: corner.card, backgroundColor: brand.tint },
  top: { flexDirection: 'row', gap: 24 },
  portrait: { width: '41%', maxWidth: 176, aspectRatio: 1 / 1.26, alignItems: 'center', justifyContent: 'center', borderRadius: 18, backgroundColor: brand.ink },
  fields: { flex: 1, gap: 10, paddingTop: 6 },
  line: { height: 12, borderRadius: 6, backgroundColor: 'rgba(20,20,22,0.12)' },
  name: { width: '78%', height: 44, marginTop: 18, borderRadius: 12 },
});
