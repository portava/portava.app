/**
 * LocationPrivacySelector — inline chip row for choosing location visibility.
 *
 * Options: Hidden / City only / Neighborhood / Exact place
 * Default: City only
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Building2, EyeOff, MapPin, Navigation } from 'lucide-react-native';
import { space } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { choice, field } from '../ui/formKit.tsx';
import type { LocationPrivacy } from '../../lib/location/placeTypes.ts'; import { webState } from '../../lib/spokenOnWeb.ts';

interface Option {
  value: LocationPrivacy;
  label: string;
  sub: string;
  Icon: React.ComponentType<{ size: number; color: string; strokeWidth: number }>;
}

const OPTIONS: Option[] = [
  { value: 'hidden', label: 'Hidden', sub: 'No location', Icon: EyeOff },
  { value: 'city', label: 'City', sub: 'City only', Icon: Building2 },
  { value: 'neighborhood', label: 'Area', sub: 'Neighborhood', Icon: MapPin },
  { value: 'exact', label: 'Exact', sub: 'Full place', Icon: Navigation },
];

interface Props {
  value: LocationPrivacy;
  onChange: (v: LocationPrivacy) => void;
  label?: string;
}

export function LocationPrivacySelector({ value, onChange, label }: Props) {
  return (
    <View style={s.wrap}>
      {label && <Text style={field.label}>{label}</Text>}
      <View style={choice.row}>
        {OPTIONS.map((opt) => {
          const selected = opt.value === value;
          return (
            <Pressable
              key={opt.value}
              style={({ pressed }) => [choice.tile, s.tile, selected && choice.on, pressed && choice.pressed]}
              onPress={() => onChange(opt.value)}
              accessibilityRole="button"
              accessibilityState={{ selected }} {...webState({ selected })}
            >
              <opt.Icon size={21} color={selected ? brand.accent : brand.ink} strokeWidth={2.2} />
              <View style={s.words}>
                <Text style={[choice.text, selected && choice.textOn]}>{opt.label}</Text>
                <Text style={[choice.small, selected && choice.smallOn]}>{opt.sub}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: space.sm },
  tile: { flexGrow: 1, flexBasis: '46%', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: space.md, minHeight: 66 },
  words: { flexShrink: 1 },
});
