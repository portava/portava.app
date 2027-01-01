/**
 * TenKStampsBadge
 *
 * A small ticket on a profile whose person has earned 10,000 or more lifetime
 * stamps. Renders null when the threshold isn't met.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Star } from 'lucide-react-native';
import { brand, voice } from '../theme/brand.ts';

interface Props {
  stampsEarned: number;
}

export function TenKStampsBadge({ stampsEarned }: Props) {
  if (stampsEarned < 10000) return null;
  return (
    <View style={styles.badge}>
      <Star size={18} color={brand.ink} fill={brand.ink} strokeWidth={2} />
      <Text style={styles.label}>10K Stamps</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    minHeight: 44,
    borderRadius: 22,
    paddingHorizontal: 17,
    paddingVertical: 10,
    backgroundColor: brand.orange,
  },
  label: { ...voice.button, color: brand.ink },
});
