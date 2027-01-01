import React from 'react';
import Svg, { Circle, G, Path, Rect } from 'react-native-svg';
import { brand } from '../../theme/brand.ts';

export function PlanGlyph({ type }: { type: 'trips' | 'events' | 'layover' | 'people' }) {
  return (
    <Svg width={30} height={30} viewBox="0 0 36 36" aria-hidden>
      <G stroke={brand.ink} strokeWidth={2.15} strokeLinejoin="round" strokeLinecap="round" fill="none">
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
        ) : type === 'people' ? (
          <>
            <Circle cx={15} cy={12} r={6} />
            <Path d="M4 30C4 19 26 19 26 30Z" />
            <Path d="M24 6Q34 12 24 18M28 22Q33 24 33 29" stroke={brand.orange} strokeWidth={2.7} />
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
