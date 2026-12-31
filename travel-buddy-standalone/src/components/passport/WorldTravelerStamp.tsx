/** The seal a passport gets at five countries: struck over the corner of the photograph, at the angle of the logo. */
import React from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Text as SvgText } from 'react-native-svg';
import { brand, TILT_DEG } from '../../theme/brand.ts';

/** An svg on the web does not take the letters of the page. */
const FACE = Platform.select({ web: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', default: undefined });

export function WorldTravelerStamp({ size = 68, style }: { size?: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.stamp, style]} pointerEvents="none" accessible accessibilityRole="image" accessibilityLabel="World Traveler stamp, 5 or more countries visited">
      <Svg width={size} height={size} viewBox="0 0 80 80">
        <Circle cx={40} cy={40} r={39} fill={brand.orange} />
        <Circle cx={40} cy={40} r={34.5} stroke={brand.ink} strokeWidth={1.4} strokeDasharray="1.5 3" fill="none" />
        <SvgText x="40" y="24" textAnchor="middle" fill={brand.ink} fontFamily={FACE} fontSize="9" fontWeight="800">World</SvgText>
        <SvgText x="40" y="50" textAnchor="middle" fill={brand.ink} fontFamily={FACE} fontSize="28" fontWeight="900" letterSpacing="-1.5">5+</SvgText>
        <SvgText x="40" y="63" textAnchor="middle" fill={brand.ink} fontFamily={FACE} fontSize="9" fontWeight="800">Traveler</SvgText>
      </Svg>
    </View>
  );
}

const s = StyleSheet.create({
  stamp: { transform: [{ rotate: TILT_DEG }] },
});
