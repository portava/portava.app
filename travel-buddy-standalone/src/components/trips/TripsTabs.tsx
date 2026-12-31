import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { brand, voice } from '../../theme/brand.ts';

export type TripsTab = 'trips' | 'events';

/** Trips or Events. It lies on the photograph of either page, at the same place on both. */
export function TripsTabs({ active, onChange, floating }: { active: TripsTab; onChange: (tab: TripsTab) => void;
  /** Stays in place while the page moves under it, so it needs a ground that hides what passes. */ floating?: boolean }) {
  return (
    <View style={[s.bar, floating && s.floating]}>
      {(['trips', 'events'] as const).map((tab) => (
        <Pressable
          key={tab}
          style={({ pressed }) => [s.tab, active === tab && s.on, pressed && s.pressed]}
          onPress={() => onChange(tab)}
          accessibilityLabel={tab === 'trips' ? 'Trips' : 'Events'}
          accessibilityRole="tab"
          accessibilityState={{ selected: active === tab }} aria-selected={active === tab}
        >
          <Text style={[s.label, active === tab && s.labelOn]}>{tab === 'trips' ? 'Trips' : 'Events'}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', marginHorizontal: 16, padding: 4, borderRadius: 27, backgroundColor: 'rgba(20,20,22,0.62)' },
  floating: { backgroundColor: brand.ink },
  tab: { flex: 1, minHeight: 46, alignItems: 'center', justifyContent: 'center', paddingVertical: 8, borderRadius: 23 },
  on: { backgroundColor: brand.paper },
  label: { ...voice.button, color: brand.paper },
  labelOn: { color: brand.ink },
  pressed: { opacity: 0.88 },
});
