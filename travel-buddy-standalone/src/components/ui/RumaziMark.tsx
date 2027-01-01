import React from 'react';
import Svg, { Path } from 'react-native-svg';
import { brand } from '../../theme/brand.ts';

/** Two offset travel tickets, drawn at the same angle as the word accents. */
export function RumaziMark({ size = 36, inverse = false }: { size?: number; inverse?: boolean }) {
  const ink = inverse ? '#FFFFFF' : brand.ink;
  return (
    <Svg width={size} height={size} viewBox="0 0 40 40" aria-hidden>
      <Path d="M4 11H13L10 31L26 34V36H4Q2 36 2 34V26A3 3 0 0 0 2 20V13Q2 11 4 11Z" fill={ink} />
      <Path d="M16 4H34Q36 4 36 6V14A3 3 0 0 0 36 20V28Q36 30 34 30H16Q14 30 14 28V20A3 3 0 0 0 14 14V6Q14 4 16 4Z" fill={brand.orange} transform="rotate(10 25 17)" />
      <Path d="M21 23V11H26A3.8 3.8 0 0 1 26 18.6H21M25 18.6L29 23" stroke={brand.ink} strokeWidth={2.7} strokeLinejoin="round" fill="none" transform="rotate(10 25 17)" />
    </Svg>
  );
}
