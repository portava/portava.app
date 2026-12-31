import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { icon } from '../../theme/tokens.ts';

interface Props {
  index: number;
}

/**
 * Numbered circle used in passport reorder rows.
 * Renders a 24px ink circle with the place in the order (1-based).
 */
export function PassportReorderRowIndex({ index }: Props) {
  return (
    <View style={styles.circle}>
      <Text style={styles.text}>{index + 1}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  circle: {
    width: icon.s24,
    height: icon.s24,
    borderRadius: icon.s24 / 2,
    backgroundColor: brand.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { fontSize: 12, lineHeight: 16, fontWeight: '800', color: brand.paper },
});
