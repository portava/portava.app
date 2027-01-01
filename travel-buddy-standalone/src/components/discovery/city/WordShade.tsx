import React from 'react';
import { StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

const SHADES = {
  /** A small tile: its words begin a quarter below its upper edge. White on it is above 3:1 there, and above 4.5:1 at the foot, over a white picture too. */
  tile: { colors: ['rgba(20,20,22,0.12)', 'rgba(20,20,22,0.5)', 'rgba(20,20,22,0.8)'], locations: [0, 0.3, 1] },
  /** A poster: its words fill the lower two thirds. */
  poster: { colors: ['rgba(20,20,22,0)', 'rgba(20,20,22,0.6)', 'rgba(20,20,22,0.9)'], locations: [0.12, 0.42, 1] },
  /** Words and buttons all over it. */
  all: { colors: ['rgba(20,20,22,0.76)', 'rgba(20,20,22,0.86)'], locations: [0, 1] },
} as const;

/** The dark behind white words on a photograph, for words that start higher than the shades of CityPhoto expect. */
export function WordShade({ kind }: { kind: keyof typeof SHADES }) {
  return <LinearGradient colors={SHADES[kind].colors} locations={SHADES[kind].locations as readonly [number, number, ...number[]]} style={StyleSheet.absoluteFill} pointerEvents="none" />;
}
