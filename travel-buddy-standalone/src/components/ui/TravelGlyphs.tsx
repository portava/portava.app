import React from 'react';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';
import { brand } from '../../theme/brand.ts';

/** Rumazi's locator. All coordinates share one viewBox so the orbit stays
 * registered to the meridians as the destination prompt changes size. */
export function DestinationGlobe({ size = 128 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 144 144" aria-hidden>
      <G transform="rotate(18 72 72)" stroke={brand.orange} fill="none" strokeWidth={1.45}>
        <Circle cx={72} cy={72} r={49} />
        <Ellipse cx={72} cy={72} rx={35} ry={49} />
        <Ellipse cx={72} cy={72} rx={14} ry={49} />
        <Path d="M23 72C35 86 109 86 121 72M27 52C43 63 101 63 117 52M37 38C54 44 90 44 107 38M28 94C48 107 96 107 116 94M39 108Q72 120 105 108" />
      </G>
      <G strokeLinecap="round" fill="none">
        <Path d="M24 82C-22 141 60 117 116 56" stroke={brand.paper} strokeWidth={6} />
        <Path d="M24 82C-22 141 60 117 116 56" stroke={brand.ink} strokeWidth={1.6} strokeDasharray="3 5" />
      </G>
      <Path d="M119 39L100 34L104 30L126 31L135 21C140 16 144 20 140 26L130 37L132 58L128 63L122 44L113 52L113 59L110 62L106 54L98 51L101 48L108 48Z"
        stroke={brand.paper} strokeWidth={2} fill={brand.ink} strokeLinejoin="round" />
    </Svg>
  );
}

export function PlanGlyph({ type }: { type: 'trips' | 'events' | 'layover' }) {
  return (
    <Svg width={34} height={34} viewBox="0 0 36 36" aria-hidden>
      <G stroke={brand.ink} strokeWidth={1.9} strokeLinejoin="round" strokeLinecap="round" fill="none">
        {type === 'trips' ? (
          <>
            <Rect x={7} y={9} width={22} height={22} rx={5} />
            <Path d="M14 9V6Q14 3 17 3H19Q22 3 22 6V9M12 31V33M24 31V33M13 9V31M23 9V31" />
            <Rect x={18} y={14} width={13} height={8} rx={2} fill={brand.orange} stroke={brand.paper} transform="rotate(-18 24 18)" />
          </>
        ) : type === 'events' ? (
          <>
            <Rect x={5} y={7} width={26} height={24} rx={5} />
            <Path d="M5 14H31M12 4V10M24 4V10" />
            <Path d="M18 16L20 20L25 21L21 24L22 29L18 26L14 29L15 24L11 21L16 20Z" fill={brand.orange} stroke="none" />
          </>
        ) : (
          <>
            <Path d="M6 26A13 13 0 0 1 20 5M31 16A13 13 0 0 1 12 30" stroke={brand.orange} strokeDasharray="2 4" />
            <Path d="M23 10L28 5Q32 2 33 5Q34 7 31 10L26 15L27 26L24 29L20 20L14 25V29L12 31L9 26L5 24L7 22H11L16 16L7 12L10 9Z" fill={brand.paper} />
          </>
        )}
      </G>
    </Svg>
  );
}
