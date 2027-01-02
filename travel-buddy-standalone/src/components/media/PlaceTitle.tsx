/** The name of the place, in the largest print the picture has: as large as its longest word allows, on two lines.
 *  A long name goes on at the smallest size: cut short, it names no place. With larger text on the phone no word is broken,
 *  and where the page gives it less room (`room`) it takes no more than that. All of it is counted in watchWords.ts. */
import React from 'react';
import { Text, useWindowDimensions, type TextStyle } from 'react-native';
import { brand, displayText } from '../../theme/brand.ts';
import { isLowScreen } from './roamBars.ts';
import { nameFit } from './watchWords.ts';

export function PlaceTitle({ name, width, room, style }: { name: string; width: number; /** How high it may be at the most. */ room?: number; style?: TextStyle }) {
  const { fontScale, height } = useWindowDimensions();
  const { size, scale, lines } = nameFit(name, width, { fontScale, low: isLowScreen(height), room });
  return (
    <Text style={[displayText(size / scale), { color: brand.paper }, style]} numberOfLines={lines}>
      {name}
    </Text>
  );
}
