/** The foot of a photograph that stands on ink: it ends in the ink itself, so no line shows where the picture stops. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { brand } from '../../theme/brand.ts';

export function InkFoot() {
  return <LinearGradient colors={['rgba(20,20,22,0)', brand.ink, brand.ink]} locations={[0, 0.86, 1]} style={s.foot} pointerEvents="none" />;
}

const s = StyleSheet.create({ foot: { position: 'absolute', left: 0, right: 0, bottom: -1, height: '40%' } });
