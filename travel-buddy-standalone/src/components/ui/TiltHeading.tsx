import React from 'react';
import { StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { brand, displayText } from '../../theme/brand.ts';
import { wordGrowth } from '../../theme/textRoom.ts';
import { TiltWord } from './TiltWord.tsx';

interface TiltHeadingProps {
  /** The words that hold still. */
  lead?: string;
  /** The word that hangs. One or two short words, always the end of the sentence. */
  accent: string;
  size: number;
  /** `true` keeps both on one line where they fit. By default the accent gets a line of its own. */
  inline?: boolean;
  color?: string;
  accentColor?: string;
  /** What a screen reader says, where that is more than the words themselves. */
  label?: string;
  style?: StyleProp<ViewStyle>;
}

/** The Rumazi headline: a sentence whose last word hangs at the angle of the logo. */
export function TiltHeading({ lead, accent, size, inline, color = brand.ink, accentColor = brand.accent, label, style }: TiltHeadingProps) {
  const text = displayText(size), { width, fontScale } = useWindowDimensions();
  // The phone enlarges the letters by its own setting, as far as the longest word still fits between the edges of the page.
  const most = wordGrowth(`${lead ?? ''} ${accent}`, size, width - 56);
  // A word turned at its left end reaches below its line by its length times sin 7. The heading makes room for that.
  const drop = Math.ceil(accent.length * size * 0.54 * 0.122 * Math.min(most, Math.max(1, fontScale)));
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={label ?? [lead, accent].filter(Boolean).join(' ')}
      style={[inline ? s.inline : s.stack, { paddingBottom: drop }, inline && { columnGap: size * 0.24 }, style]}>
      {lead ? <Text maxFontSizeMultiplier={most} style={[text, { color }]}>{lead}</Text> : null}
      <TiltWord most={most} style={[text, { color: accentColor }, !inline && lead ? { marginTop: -0.07 * size } : null]}>{accent}</TiltWord>
    </View>
  );
}

const s = StyleSheet.create({
  stack: { alignItems: 'flex-start' },
  inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline' },
});
