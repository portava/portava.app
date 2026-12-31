import React from 'react';
import { StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { SHADES } from '../ui/CityPhoto.tsx';

/** The shade of CityPhoto, for a picture that is drawn on top of it: words on a cover need it as much as words on a city. */
export function PhotoShade({ shade }: { shade: keyof typeof SHADES }) {
  return (
    <LinearGradient colors={SHADES[shade].colors} locations={SHADES[shade].locations as readonly [number, number, ...number[]]}
      style={StyleSheet.absoluteFill} pointerEvents="none" />
  );
}
