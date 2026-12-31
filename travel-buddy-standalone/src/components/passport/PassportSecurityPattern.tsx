/**
 * PassportSecurityPattern: the guilloche of a real passport, the woven rosette that is printed under the words so that
 * a page cannot be copied. Decoration only: it takes no touches and says nothing to a screen reader.
 */
import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { brand } from '../../theme/brand.ts';

const BOX = 400;
const STEPS = 216;

/** One ring of the weave: the same wave drawn `strands` times, each a little further round. */
function weave(inner: number, outer: number, waves: number, strands: number): string {
  const middle = (inner + outer) / 2, reach = (outer - inner) / 2;
  let d = '';
  for (let strand = 0; strand < strands; strand++) {
    const shift = (strand / strands) * Math.PI * 2;
    for (let step = 0; step <= STEPS; step++) {
      const at = (step / STEPS) * Math.PI * 2;
      const r = middle + reach * Math.cos(waves * at + shift);
      d += `${step ? 'L' : 'M'}${(BOX / 2 + r * Math.cos(at)).toFixed(1)} ${(BOX / 2 + r * Math.sin(at)).toFixed(1)}`;
    }
  }
  return d;
}

// Drawn once for the whole app. Every page of the passport shows the same rosette.
const ROSETTE = weave(118, 196, 12, 9) + weave(58, 128, 9, 8) + weave(8, 66, 6, 6);

interface Props {
  opacity?: number;
  /** The ink of the print. */
  color?: string;
  /** How wide the rosette is, in points. */
  size?: number;
  /** Where on the page it is printed. By default it runs off the lower right corner. */
  style?: StyleProp<ViewStyle>;
}

export function PassportSecurityPattern({ opacity = 1, color = brand.orange, size = 380, style }: Props) {
  return (
    <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, s.clip, { opacity }]}>
      <View style={[s.corner, { width: size, height: size, right: -size * 0.3, bottom: -size * 0.3 }, style]}>
        <Svg width={size} height={size} viewBox={`0 0 ${BOX} ${BOX}`}>
          <Path d={ROSETTE} stroke={color} strokeWidth={0.8} fill="none" />
        </Svg>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  clip: { overflow: 'hidden' },
  corner: { position: 'absolute' },
});
