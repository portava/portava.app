/**
 * stamps/StampCategoryFilter — horizontal pill strip for filtering
 * the stamp grid by category. "All" clears the filter.
 */
import React from 'react';
import { ScrollView, Pressable, Text, StyleSheet, View } from 'react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

export type StampCategory =
  | ''
  | 'location'
  | 'trips'
  | 'events'
  | 'social'
  | 'safety'
  | 'rent_buddy';

const CATEGORIES: { value: StampCategory; label: string }[] = [
  { value: '',           label: tr('common.all') },
  { value: 'location',   label: tr('stamps.location') },
  { value: 'trips',      label: tr('stamps.trips') },
  { value: 'events',     label: tr('stamps.events') },
  { value: 'social',     label: tr('stamps.social') },
  { value: 'safety',     label: tr('stamps.safety') },
  { value: 'rent_buddy', label: tr('stamps.rentABuddy') },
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
            accessibilityState={{ selected: Boolean(selected === c.value) }}
            key={c.value}
            style={[styles.pill, selected === c.value && styles.pillActive]}
            onPress={() => onCategoryChange(c.value)}
            hitSlop={4}
          >
            <Text style={[styles.pillText, selected === c.value && styles.pillTextActive]}>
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
  row:  { paddingHorizontal: space.lg, gap: space.xs, alignItems: 'center' },
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  pillActive: {
    borderColor: color.signal,
    backgroundColor: '#FFF0F3',
  },
  pillText:       { ...t.small, color: color.mute, fontWeight: '600' },
  pillTextActive: { color: color.signal },
});
