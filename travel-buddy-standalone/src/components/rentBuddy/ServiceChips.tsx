import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { buddyServiceName } from '../../lib/buddyServices.ts';
import type { BuddyCategory } from '../../services/rentABuddy.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

/** The services people can choose from, in the order of the page. */
export const BUDDY_SERVICES: BuddyCategory[] = ['city', 'nightlife', 'language', 'shopping', 'arrival', 'content', 'adventure', 'other'];

interface ServiceChipsProps {
  value: BuddyCategory | undefined;
  onChange: (service: BuddyCategory | undefined) => void;
  /** On ink. */
  dark?: boolean;
  /** The first one, which takes the choice back. */
  all?: string;
}

export function ServiceChips({ value, onChange, dark, all = 'All' }: ServiceChipsProps) {
  return (
    <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} style={s.bar} contentContainerStyle={s.row}>
      {[undefined, ...BUDDY_SERVICES].map(service => {
        const on = value === service;
        return (
          <Pressable key={service ?? 'all'} accessibilityRole="button" accessibilityState={{ selected: on }} {...webState({ selected: on })}
            style={({ pressed }) => [s.chip, dark && s.chipDark, on && (dark ? s.onDark : s.on), pressed && s.pressed]}
            onPress={() => onChange(service)}>
            <Text style={[s.text, dark && s.textDark, on && (dark ? s.textOnDark : s.textOn)]}>{service ? buddyServiceName(service) : all}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  bar: { flexGrow: 0, flexShrink: 0 },
  row: { flexDirection: 'row', gap: 7, paddingHorizontal: 16 },
  chip: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 17, paddingVertical: 10, backgroundColor: brand.soft },
  chipDark: { backgroundColor: '#26262B' },
  on: { backgroundColor: brand.ink },
  onDark: { backgroundColor: brand.paper },
  text: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  textDark: { color: brand.paper },
  textOn: { color: brand.paper },
  textOnDark: { color: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});
