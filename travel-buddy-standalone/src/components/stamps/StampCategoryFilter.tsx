/**
 * stamps/StampCategoryFilter — one row of round choices for filtering
 * the stamp grid by category. "All" clears the filter.
 */
import React from 'react';
import { ScrollView, Pressable, Text, StyleSheet, View } from 'react-native';
import { space } from '../../theme/tokens.ts';
import { choice } from '../ui/formKit.tsx';

export type StampCategory =
  | ''
  | 'location'
  | 'trips'
  | 'events'
  | 'social'
  | 'safety'
  | 'rent_buddy'
  | 'special';

const CATEGORIES: { value: StampCategory; label: string }[] = [
  { value: '',           label: 'All' },
  { value: 'location',   label: 'Location' },
  { value: 'trips',      label: 'Trips' },
  { value: 'events',     label: 'Events' },
  { value: 'social',     label: 'Social' },
  { value: 'safety',     label: 'Safety' },
  { value: 'rent_buddy', label: 'Rent a Buddy' },
  { value: 'special',    label: 'Special' },
];

interface Props {
  selected: StampCategory;
  onCategoryChange: (cat: StampCategory) => void;
}

export function StampCategoryFilter({ selected, onCategoryChange }: Props) {
  return (
    <View style={styles.wrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
      >
        {CATEGORIES.map((c) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(selected === c.value) }} aria-pressed={Boolean(selected === c.value)}
            key={c.value}
            style={({ pressed }) => [choice.chip, selected === c.value && choice.on, pressed && choice.pressed]}
            onPress={() => onCategoryChange(c.value)}
          >
            <Text style={[choice.text, selected === c.value && choice.textOn]}>
              {c.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: space.sm },
  row:  { paddingHorizontal: space.lg, gap: space.sm, alignItems: 'center' },
});
