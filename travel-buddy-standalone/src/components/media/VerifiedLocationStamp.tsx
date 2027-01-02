/**
 * VerifiedLocationStamp: the stamp on a picture that was taken at the place it is tagged with.
 *
 * Rendered on top of media when `locationVerified` is true on the item. It hangs at the one angle of the brand and takes
 * no touches. It does not print the name of the place: that stands in large print right beside it, and the same name
 * twice was the clutter. A screen reader hears both.
 */

import React from 'react';
import { View, Text, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { MapPinCheckInside } from 'lucide-react-native';
import { brand, TILT_DEG } from '../../theme/brand.ts';

export interface VerifiedLocationStampProps {
  /** The place the picture was taken at. Spoken, not printed. */
  locationName: string;
  /** On a tile of the grid. */
  small?: boolean;
  /** Where the words have no room: the pin alone, on the same tilted stamp. Words cut in half say nothing. */
  wordless?: boolean;
  /** Optional container style — use to position the stamp absolutely. */
  style?: StyleProp<ViewStyle>;
}

export function VerifiedLocationStamp({ locationName, small = false, wordless = false, style }: VerifiedLocationStampProps) {
  return (
    <View style={[s.wrap, style]} pointerEvents="none">
      <View style={[s.stamp, small && s.stampSmall]} accessible accessibilityLabel={`Verified here: ${locationName}`}>
        <MapPinCheckInside size={wordless ? 16 : small ? 12 : 15} color={brand.accent} strokeWidth={2.4} />
        {wordless ? null : <Text style={[s.words, small && s.wordsSmall]} numberOfLines={1}>Verified here</Text>}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: {
    alignSelf: 'flex-start',
    transform: [{ rotate: TILT_DEG }],
  },
  stamp: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.85)',
    borderRadius: 9,
    backgroundColor: 'rgba(20,20,22,0.76)', // census-media §31.12: its own ink ground, on which the words and the pin clear their limits over a white photo
    paddingHorizontal: 9, paddingVertical: 4,
  },
  stampSmall: { gap: 3, borderWidth: 1.2, borderRadius: 7, paddingHorizontal: 6, paddingVertical: 2 },
  words: {
    flexShrink: 1, fontSize: 13, lineHeight: 17, fontWeight: '800', letterSpacing: -0.3,
    color: brand.paper,
  },
  wordsSmall: { fontSize: 11, lineHeight: 14, letterSpacing: -0.2 },
});
