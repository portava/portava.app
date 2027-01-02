/**
 * MapFilterSheet — bottom sheet overlay for toggling map entity layers.
 *
 * Each toggleable layer (Buddies, Events, Gems, Trips, Friends) gets a row
 * with the sign and the colour of its pins, a label and a switch; the whole row is
 * the switch. State is persisted to AsyncStorage so the user's preferences survive app restarts.
 *
 * 'places' and 'travelers' are controlled by DiscoveryMapView's own filter UI
 * and are intentionally excluded here to avoid conflicting controls.
 */
import React, { useEffect, useState } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  ScrollView,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CalendarDays, Heart, Plane, Sparkles, Users, type LucideIcon } from 'lucide-react-native';
import { MAP_SHEET_PAD, MapSheetGrip, MapSheetHeader, MapSheetRow, MapSwitch, mapSheet } from './MapSheetParts.tsx';
import { spokenValue } from '../../lib/spokenValue.ts';
import { MAP_LAYER_CONFIG, TOGGLEABLE_LAYERS } from '../../types/mapTypes.ts';
import type { ToggleableEntityType } from '../../types/mapTypes.ts';

const STORAGE_KEY = 'map_entity_layers_v1';

const DEFAULT_ENABLED: ToggleableEntityType[] = [...TOGGLEABLE_LAYERS];

/** Load saved layer preferences from AsyncStorage. */
export async function loadEnabledLayers(): Promise<ToggleableEntityType[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_ENABLED;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_ENABLED;
    // Only keep values that are still valid toggleable types.
    const valid = parsed.filter((v): v is ToggleableEntityType =>
      TOGGLEABLE_LAYERS.includes(v as ToggleableEntityType),
    );
    return valid.length > 0 ? valid : DEFAULT_ENABLED;
  } catch {
    return DEFAULT_ENABLED;
  }
}

export async function saveEnabledLayers(layers: ToggleableEntityType[]): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(layers));
  } catch {
    // non-fatal — preferences revert to default on next mount
  }
}

// ── Layer descriptions ─────────────────────────────────────────────────────────

const LAYER_DESCRIPTION: Record<ToggleableEntityType, string> = {
  buddies: 'Local guides available for hire',
  events:  'Live & upcoming events (next 24 h)',
  gems:    'Community hidden gems',
  trips:   'Your public & friends-visible trips',
  friends: 'Circle members sharing their location',
};

/** The signs of their pins (EntityMarkers.tsx). */
const LAYER_SIGN: Record<ToggleableEntityType, LucideIcon> = { buddies: Users, events: CalendarDays, gems: Sparkles, trips: Plane, friends: Heart };

// ── Component ─────────────────────────────────────────────────────────────────

export interface MapFilterSheetProps {
  visible: boolean;
  onClose: () => void;
  enabledLayers: ToggleableEntityType[];
  onChangeEnabledLayers: (layers: ToggleableEntityType[]) => void;
}

export function MapFilterSheet({
  visible,
  onClose,
  enabledLayers,
  onChangeEnabledLayers,
}: MapFilterSheetProps) {
  const [localEnabled, setLocalEnabled] = useState<Set<ToggleableEntityType>>(
    () => new Set(enabledLayers),
  );

  // Sync local state when parent changes (e.g. after initial AsyncStorage load).
  useEffect(() => {
    setLocalEnabled(new Set(enabledLayers));
  }, [enabledLayers]);

  const toggle = (layer: ToggleableEntityType) => {
    const next = new Set(localEnabled);
    if (next.has(layer)) next.delete(layer);
    else next.add(layer);
    setLocalEnabled(next);
    const arr = TOGGLEABLE_LAYERS.filter((l) => next.has(l));
    onChangeEnabledLayers(arr);
    void saveEnabledLayers(arr);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Backdrop */}
      <Pressable accessible={false} style={mapSheet.scrim} onPress={onClose} />

      <View style={s.foot} pointerEvents="box-none">
        <View style={[mapSheet.page, s.sheet]}>
          <MapSheetGrip />
          <MapSheetHeader title="Map Layers" subtitle="Toggle which types of pins appear on the map." onClose={onClose} />

          <ScrollView
            style={s.list}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
          >
            <View style={mapSheet.group}>
              {TOGGLEABLE_LAYERS.map((layer) => {
                const cfg = MAP_LAYER_CONFIG[layer];
                const enabled = localEnabled.has(layer);
                return (
                  <MapSheetRow
                    key={layer}
                    icon={LAYER_SIGN[layer]}
                    tint={cfg.color}
                    label={cfg.label}
                    sub={LAYER_DESCRIPTION[layer]}
                    onPress={() => toggle(layer)}
                    accessibilityRole="switch"
                    accessibilityLabel={cfg.label}
                    accessibilityState={{ checked: enabled }}
                    accessibilityValue={spokenValue(LAYER_DESCRIPTION[layer])}
                    trailing={<MapSwitch on={enabled} />}
                    style={s.row}
                  />
                );
              })}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  foot: { flex: 1, justifyContent: 'flex-end' },
  sheet: { maxHeight: '88%', paddingBottom: 34 },
  list: { flexGrow: 0 },
  listContent: { paddingHorizontal: MAP_SHEET_PAD - 4 },
  row: { minHeight: 68, paddingHorizontal: 14 },
});
