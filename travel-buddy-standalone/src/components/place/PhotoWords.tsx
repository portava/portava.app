import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';

/** Under the name on the photograph: what kind of thing, and where. A picture of its city is said to be one. */
export function PhotoWords({ line, city, thing = 'place' }: { line: string | null; /** Where the photograph is of the city. */ city?: string | null; thing?: string }) {
  const elsewhere = city && cityPhotoUri(city) ? city : null;
  if (!line && !elsewhere) return null;
  return (
    <View pointerEvents="none" style={{ gap: 3 }}>
      {line ? <Text style={s.line}>{line}</Text> : null}
      {elsewhere ? <Text style={s.small}>The photo shows {elsewhere.split(',')[0]}, not this {thing}.</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  line: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.paper },
  small: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: brand.paper },
});
