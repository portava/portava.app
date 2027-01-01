/**
 * RouteLeg: the line between two chapters of a passport, with the airport codes it connects. A leg that was travelled
 * is drawn through; one that is still ahead is dotted.
 */
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { brand, voice } from '../../theme/brand.ts';
import { cityCode } from '../../lib/visuals/cityPhotos.ts';

const HEIGHT = 140;
/** Where the line leaves the page above and where it lands on the page below. */
const EDGE = 26;

interface RouteLegProps {
  /** The later place, above. */
  from: string | null;
  /** The earlier place, below. */
  to: string | null;
  /** Starts on the right and lands on the left. */
  mirrored?: boolean;
  /** Not travelled yet. */
  ahead?: boolean;
  /** The time between the two, where it is known. */
  words?: string | null;
}

export function RouteLeg({ from, to, mirrored = false, ahead = false, words }: RouteLegProps) {
  const [width, setWidth] = useState(0);
  const start = mirrored ? width - EDGE : EDGE;
  const end = mirrored ? EDGE : width - EDGE;
  const upper = from ? cityCode(from) : null, lower = to ? cityCode(to) : null;
  return (
    <View style={s.leg} onLayout={({ nativeEvent }) => setWidth(Math.round(nativeEvent.layout.width))} pointerEvents="none">
      {width > 0 ? (
        <Svg width={width} height={HEIGHT} style={StyleSheet.absoluteFill} aria-hidden>
          <Path d={`M${start} 8C${start} ${HEIGHT * 0.94} ${end} ${HEIGHT * 0.06} ${end} ${HEIGHT - 8}`} fill="none"
            stroke={brand.orange} strokeWidth={3} strokeLinecap="round" strokeDasharray={ahead ? '0.5 9' : undefined} />
          <Circle cx={start} cy={8} r={6} fill={ahead ? brand.paper : brand.orange} stroke={brand.orange} strokeWidth={3} />
          <Circle cx={end} cy={HEIGHT - 8} r={6} fill={brand.orange} stroke={brand.orange} strokeWidth={3} />
        </Svg>
      ) : null}
      {/* The chapters name their cities. The codes are the print on the ticket. */}
      <Text style={[s.code, s.upper, mirrored ? s.right : s.left]} maxFontSizeMultiplier={1.2} aria-hidden>{upper}</Text>
      <Text style={[s.code, s.lower, mirrored ? s.left : s.right]} maxFontSizeMultiplier={1.2} aria-hidden>{lower}</Text>
      {/* The line leaves the corner under its start free. */}
      {words ? <Text style={[s.words, mirrored ? s.wordsRight : s.wordsLeft]} maxFontSizeMultiplier={1.3}>{words}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  leg: { height: HEIGHT, marginVertical: -2 },
  upper: { position: 'absolute', top: 7 },
  lower: { position: 'absolute', bottom: 5 },
  left: { left: EDGE + 20 },
  right: { right: EDGE + 20 },
  code: { ...voice.code, fontSize: 30, lineHeight: 34, letterSpacing: -1.1, color: brand.ink },
  words: { position: 'absolute', bottom: 10, maxWidth: '56%', fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },
  wordsLeft: { left: EDGE - 6 },
  wordsRight: { right: EDGE - 6, textAlign: 'right' },
});
