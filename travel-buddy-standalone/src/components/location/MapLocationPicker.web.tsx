/**
 * MapLocationPicker — web stub.
 * MapLibre requires a native runtime; this stub keeps Metro happy on web.
 * The map-pick flow is native-only.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { MapPin } from 'lucide-react-native';
import { space } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { choice, people, sheet } from '../ui/formKit.tsx';
import type { MapLocationPickerProps } from './MapLocationPicker';

export function MapLocationPicker({ visible, onCancel }: MapLocationPickerProps) {
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      <View style={s.root}>
        <MapPin size={52} strokeWidth={2} color={brand.orange} />
        <Text style={people.stateTitle}>Map location picker is only available on iOS and Android.</Text>
        <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, pressed && choice.pressed]} onPress={onCancel}>
          <Text style={sheet.secondText}>Close</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper, gap: space.xl, padding: space.xl },
});
