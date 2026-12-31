/**
 * The one shade on a full-screen picture. It rises from the bottom edge behind the words and fades out above them, so
 * the picture fills the screen and nothing on it stands in a box.
 *
 * It is drawn behind the block of words it belongs to, at the height that block turns out to have: from the first line
 * down it is never thinner than the first colour of its list, which is what mediaContrast.test.ts measures over a white
 * picture. The fade lies wholly above the first line and is not relied on by any word.
 */
import React, { useState } from 'react';
import { StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

/** From the first line to the bottom edge. */
export const WORDS_SHADE = ['rgba(20,20,22,0.74)', 'rgba(20,20,22,0.94)'] as const;
/** The same on the arch of a gem in the grid. */
export const ARCH_SHADE = ['rgba(20,20,22,0.76)', 'rgba(20,20,22,0.92)'] as const;
/** The same behind a gem: the quiet colours of its state need a darker ground. */
export const GEM_SHADE = ['rgba(20,20,22,0.88)', 'rgba(20,20,22,0.96)'] as const;

/** The fade above the first line, and the little room between the two. */
const FADE = 190;
const HEAD = 6;
/** How the fade grows, as [how far down it, how much of the first colour is there]. */
const EASE = [[0, 0], [0.25, 0.16], [0.55, 0.5], [0.82, 0.84]] as const;

const alphaOf = (colour: string) => Number(/([\d.]+)\)$/.exec(colour)?.[1] ?? 0);

interface Props {
  colors?: readonly [string, string];
  /** How far the shade reaches past its block: to the left edge of the picture, and down to its bottom. */
  left?: number;
  under?: number;
  /** How far above the first line the fade begins. */
  fade?: number;
  /** Past the right edge. The picture has to clip what is too much of it. */
  right?: number;
}

/** Put it at the head of the block of words: it draws itself behind them. */
export function WordsShade({ colors = WORDS_SHADE, left = 0, right = 0, under = 0, fade: above = FADE }: Props) {
  // One gradient, not a fade set on top of a ground: two would meet in a visible line.
  const [height, setHeight] = useState(above + 380);
  const fade = Math.min(0.9, above / height);
  return (
    <LinearGradient
      pointerEvents="none" testID="words-shade"
      onLayout={(event) => { const { height: measured } = event.nativeEvent.layout; if (measured > 0) setHeight(measured); }}
      colors={[...EASE.map(([, part]) => `rgba(20,20,22,${(alphaOf(colors[0]) * part).toFixed(3)})`), ...colors] as unknown as readonly [string, string, ...string[]]}
      locations={[...EASE.map(([at]) => at * fade), fade, 1] as unknown as readonly [number, number, ...number[]]}
      style={[s.shade, { top: -(above + HEAD), left: 0 - left, right: 0 - right, bottom: 0 - under }]}
    />
  );
}

const s = StyleSheet.create({
  shade: { position: 'absolute' },
});
