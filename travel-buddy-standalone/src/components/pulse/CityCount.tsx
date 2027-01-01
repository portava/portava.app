import React from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { brand, displayText } from '../../theme/brand.ts';
import { countWords, type Counts } from './cityBeat.ts';

/** "3 on now, 4 later today": what was loaded, counted. Says nothing where there is nothing to count. */
export function CityCount({ counts }: { counts: Counts }) {
  const { fontScale } = useWindowDimensions(), parts = countWords(counts);
  if (!parts.length) return null;
  const size = Math.round(33 / Math.max(1, Math.min(fontScale, 1.3)));
  return (
    <View style={s.box}>
      <Text accessibilityRole="header" style={[displayText(size), s.words, { lineHeight: Math.ceil(size * 1.12) }]}>
        {parts.map(({ count, words }, at) => (
          <Text key={words}>{at ? ', ' : ''}<Text style={s.number}>{count}</Text> {words}</Text>
        ))}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  box: { paddingHorizontal: 20, paddingTop: 24 },
  words: { color: brand.ink },
  number: { color: brand.strong, fontVariant: ['tabular-nums'] },
});
