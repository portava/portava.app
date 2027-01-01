/**
 * GridFilterBar — horizontal scrollable chip row for the Grid feed.
 *
 * Chips: All · Videos · Photos · Following · Saved · Nearby
 *
 * Behaviour:
 *   - Tapping a chip calls onFilterChange and resets the feed cursor.
 *   - The Nearby chip is hidden when location permission has not been granted
 *     (checked via expo-location on mount).
 *   - If the position fetch fails after the chip is tapped (e.g. permission
 *     revoked mid-session), a brief inline message is shown below the chip row
 *     and the Nearby chip stays active so the user can retry.
 *   - The whole bar is hidden when MEDIA_VIEW_MODE_GRID_ENABLED is false
 *     (the parent GridFeed handles that gate, but the chip is still listed here
 *     in case a tighter per-chip gate is needed later).
 *
 * Does not fetch data — it is a pure controlled component.
 */

import React, { useEffect, useState } from 'react';
import {
  ScrollView,
  View,
  Text,
  Pressable,
  StyleSheet,
  Platform,
} from 'react-native';
import { MapPin } from 'lucide-react-native';
import type { GridFilter } from '../../types/media.ts';
import { brand, voice } from '../../theme/brand.ts';
import { color, space, radius } from '../../theme/tokens.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

// ── Chip definitions ──────────────────────────────────────────────────────────

interface ChipDef {
  key: GridFilter;
  label: string;
  /** When true the chip is only shown after a runtime check passes. */
  requiresLocationPermission?: boolean;
}

const ALL_CHIPS: ChipDef[] = [
  { key: 'all',       label: 'All' },
  { key: 'videos',    label: 'Videos' },
  { key: 'photos',    label: 'Photos' },
  { key: 'following', label: 'Following' },
  { key: 'saved',     label: 'Saved' },
  { key: 'nearby',    label: 'Nearby', requiresLocationPermission: true },
];

// ── Props ─────────────────────────────────────────────────────────────────────

export interface GridFilterBarProps {
  selectedFilter: GridFilter;
  /**
   * Called when the user selects a chip.
   * For filter=nearby the caller also receives the viewer's current coordinates
   * so it can forward them to the API for radius filtering. Coordinates are
   * omitted for all other filters and when the position fetch fails (the bar
   * shows an inline error message in that case so the caller does not need to).
   */
  onFilterChange: (filter: GridFilter, coords?: { lat: number; lng: number }) => void;
}

// ── Hook: location permission ─────────────────────────────────────────────────

/**
 * Returns true once the viewer has granted foreground location permission.
 * Falls back to false on any error or on platforms where the API is unavailable.
 */
function useLocationPermissionGranted(): boolean {
  const [granted, setGranted] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Lazy import so the module is never loaded if unused at import time.
        const Location = await import('expo-location');
        const { status } = await Location.getForegroundPermissionsAsync();
        if (!cancelled) setGranted(status === 'granted');
      } catch {
        // expo-location unavailable or permission API not ready — leave false.
      }
    })();
    return () => { cancelled = true; };
  }, []);

  return granted;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function GridFilterBar({ selectedFilter, onFilterChange }: GridFilterBarProps) {
  const locationGranted = useLocationPermissionGranted();

  /**
   * True when the most recent Nearby tap failed to obtain a position.
   * Cleared as soon as the user taps any other chip or Nearby succeeds.
   */
  const [locationError, setLocationError] = useState(false);

  const visibleChips = ALL_CHIPS.filter(
    (c) => !c.requiresLocationPermission || locationGranted,
  );

  return (
    <View style={styles.wrapper}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
        keyboardShouldPersistTaps="handled"
      >
        {visibleChips.map((chip) => {
          const active = selectedFilter === chip.key;

          const handlePress = async () => {
            if (chip.key === 'nearby') {
              try {
                const Location = await import('expo-location');
                const pos = await Location.getCurrentPositionAsync({
                  accuracy: Location.Accuracy.Balanced,
                });
                setLocationError(false);
                onFilterChange('nearby', {
                  lat: pos.coords.latitude,
                  lng: pos.coords.longitude,
                });
              } catch {
                // Position unavailable — activate the chip so the user can
                // retry, show the inline error banner, and let the server fall
                // back to all-public posts so the feed isn't left empty.
                setLocationError(true);
                onFilterChange('nearby');
              }
            } else {
              setLocationError(false);
              onFilterChange(chip.key);
            }
          };

          return (
            <Pressable
              key={chip.key}
              style={({ pressed }) => [styles.chip, active && styles.chipActive, pressed && styles.chipPressed]}
              onPress={handlePress}
              accessibilityRole="button"
              accessibilityState={{ selected: active }} {...webState({ selected: active })}
              accessibilityLabel={chip.label}
            >
              {chip.key === 'nearby' && (
                <MapPin
                  size={16}
                  color={active ? brand.accent : brand.ink}
                  strokeWidth={2.2}
                />
              )}
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {chip.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {locationError && (
        <View
          style={styles.locationErrorBanner}
          accessibilityLiveRegion="polite"
          accessibilityLabel="Location unavailable. Showing all posts."
        >
          <Text style={styles.locationErrorText}>
            Location unavailable. Showing all posts.
          </Text>
        </View>
      )}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: color.paper,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    gap: space.sm,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: brand.soft,
  },
  chipActive: {
    backgroundColor: brand.ink,
  },
  chipPressed: {
    opacity: 0.92, transform: [{ scale: 0.975 }],
  },
  chipText: {
    ...voice.button, fontSize: 15,
    color: brand.ink,
  },
  chipTextActive: {
    color: brand.paper,
  },
  locationErrorBanner: {
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
  },
  locationErrorText: {
    fontSize: 14, lineHeight: 20, letterSpacing: -0.15,
    color: brand.secondary,
  },
});
