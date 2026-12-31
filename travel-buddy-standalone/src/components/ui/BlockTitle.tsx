/** The large title of an empty page or of a failure: 33, and smaller where its longest word would break in the middle. */
import React from 'react';
import { Text, useWindowDimensions } from 'react-native';
import { brand, displayText, sizeThatFits } from '../../theme/brand.ts';

/** As wide as these blocks get, and their distance from both edges. */
const ROOM = 480, EDGES = 48;

export function BlockTitle({ children }: { children: string }) {
  const { width, fontScale } = useWindowDimensions();
  const size = sizeThatFits(children, Math.min(width, ROOM) - EDGES, fontScale, 33, 20);
  return <Text style={[displayText(size), { lineHeight: Math.ceil(size * 1.09), color: brand.ink }]}>{children}</Text>;
}
