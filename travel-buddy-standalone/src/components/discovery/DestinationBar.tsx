import React, { useState } from 'react';
import { Text, Pressable, StyleSheet } from 'react-native';
import { MapPin, ChevronDown } from 'lucide-react-native';
import { maxTextScale } from '../../theme/tokens.ts';
import { brand, voice } from '../../theme/brand.ts';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { GEO_FIELD_IDS } from '../../platform/input-assistance/geographic/geoFields.ts';
import type { Place } from '../../lib/location/placeTypes.ts';

interface DestinationBarProps {
  compact?: boolean;
  destination: string | null;
  onSelectPlace: (place: Place) => void;
}

export function DestinationBar({ compact, destination, onSelectPlace }: DestinationBarProps) {
  const [pickerVisible, setPickerVisible] = useState(false);

  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={destination ? `Change destination, ${destination}` : 'Pick a destination'}
        style={({ pressed }) => [styles.bar, pressed && styles.pressed]} onPress={() => setPickerVisible(true)}>
        <MapPin size={18} color={brand.ink} strokeWidth={2.4} />
        <Text style={styles.dest} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.control}>
          {destination || (compact && 'City') || 'Choose city'}
        </Text>
        <ChevronDown size={17} color={brand.ink} strokeWidth={2.4} />
      </Pressable>

      {/* §14/§35 (G85) — THIS IS THE CITY PICKER. It is titled "Search
          destination" and prompts for "City, island or region", it is the
          Discovery surface a traveller uses to choose where they are looking,
          and until now it declared NO assist context at all: `GlobalPlacePicker`
          fell back to the `__geo_no_assist__` fieldId, so the platform was off
          for it entirely and `city_picker` was a registered context that no
          screen in the app ever mounted.

          Declaring it wires three things that already existed and had no host:
          the `city_picker` policy (`allowPersonalization: true`,
          `zeroStateAssistance: true`, `minChars: 1`), the selection recorder
          `GlobalPlacePicker` already calls on select, and the zero-character
          recents that read back per (user, context). Nothing new is built here —
          the surface simply stops being anonymous to the platform. */}
      <GlobalPlacePicker
        visible={pickerVisible}
        title="Search destination"
        placeholder="City, island or region…"
        allowGPS={false}
        usedFor="discovery_destination"
        assistContext="city_picker"
        assistFieldId={GEO_FIELD_IDS.cityPicker}
        sessionContext={{ surface: 'discovery_destination' }}
        onSelect={(place) => {
          setPickerVisible(false);
          onSelectPlace(place);
        }}
        onClose={() => setPickerVisible(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  // White, for the photograph or the orange it stands on.
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 46,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 23,
    flexShrink: 1,
    maxWidth: '80%',
    backgroundColor: brand.paper,
  },
  pressed: { transform: [{ scale: 0.97 }], opacity: 0.88 },
  dest: { ...voice.button, color: brand.ink, flexShrink: 1 },
});

export default DestinationBar;
