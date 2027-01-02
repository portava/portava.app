/**
 * GemsFilterBar — area mode + category filter bar for the Gems feed.
 *
 * Top row: area chips — Near Me · This City · My Trip · All
 * Bottom row: scrollable category chips
 *
 * Feature flag behaviour:
 *   - nearMeEnabled=false  → Near Me chip is hidden
 *   - Requesting Near Me for the first time triggers location permission prompt
 *     via the onRequestNearMe callback (caller handles the permission flow).
 */
import React, { useCallback } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { Droplets, Flower2, Landmark, Leaf, Martini, ShoppingBag, Sunrise, TreePalm, Utensils, type LucideIcon } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { color, space, radius } from '../../theme/tokens.ts';
import type { GeoAreaMode, GemCategory } from '../../stores/mediaStore.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

// ── Area mode ─────────────────────────────────────────────────────────────────

interface AreaChip {
  key: GeoAreaMode;
  label: string;
}

const AREA_CHIPS: AreaChip[] = [
  { key: 'near_me',   label: 'Near Me'   },
  { key: 'this_city', label: 'This City' },
  { key: 'my_trip',   label: 'My Trip'   },
  { key: 'all',       label: 'All'       },
];

// ── Category chips ────────────────────────────────────────────────────────────

interface CategoryChip {
  key: GemCategory;
  label: string;
  icon: LucideIcon;
}

const CATEGORY_CHIPS: CategoryChip[] = [
  { key: 'food',       label: 'Food',       icon: Utensils    },
  { key: 'nightlife',  label: 'Nightlife',  icon: Martini     },
  { key: 'nature',     label: 'Nature',     icon: Leaf        },
  { key: 'beaches',    label: 'Beaches',    icon: TreePalm    },
  { key: 'waterfalls', label: 'Waterfalls', icon: Droplets    },
  { key: 'views',      label: 'Views',      icon: Sunrise     },
  { key: 'culture',    label: 'Culture',    icon: Landmark    },
  { key: 'shopping',   label: 'Shopping',   icon: ShoppingBag },
  { key: 'wellness',   label: 'Wellness',   icon: Flower2     },
];

// ── Props ─────────────────────────────────────────────────────────────────────

export interface GemsFilterBarProps {
  areaMode: GeoAreaMode;
  category: GemCategory | null;
  onAreaModeChange: (mode: GeoAreaMode) => void;
  onCategoryChange: (cat: GemCategory | null) => void;
  /**
   * When false, the Near Me chip is hidden entirely.
   * Driven by MEDIA_HIDDEN_GEMS_NEARBY_ENABLED feature flag.
   */
  nearMeEnabled?: boolean;
  /**
   * Called when the user taps Near Me for the first time (or when no location
   * permission has been granted yet). The parent should trigger the permission
   * flow and, on success, update its own location state.
   */
  onRequestNearMe?: () => void;
  /** True while location is being resolved (shows an inline spinner on the chip). */
  nearMeLoading?: boolean;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function GemsFilterBar({
  areaMode,
  category,
  onAreaModeChange,
  onCategoryChange,
  nearMeEnabled = true,
  onRequestNearMe,
  nearMeLoading = false,
}: GemsFilterBarProps) {
  const visibleAreaChips = nearMeEnabled
    ? AREA_CHIPS
    : AREA_CHIPS.filter((c) => c.key !== 'near_me');

  const handleAreaPress = useCallback((key: GeoAreaMode) => {
    if (key === 'near_me' && onRequestNearMe) {
      onRequestNearMe();
    }
    onAreaModeChange(key);
  }, [onAreaModeChange, onRequestNearMe]);

  const handleCategoryPress = useCallback((key: GemCategory) => {
    onCategoryChange(category === key ? null : key);
  }, [category, onCategoryChange]);

  return (
    <View style={styles.root}>
      {/* Area mode chips */}
      <View style={styles.areaRow}>
        {visibleAreaChips.map(({ key, label }) => {
          const active = key === areaMode;
          const showSpinner = key === 'near_me' && nearMeLoading;
          return (
            <Pressable
              key={key}
              style={({ pressed }) => [
                styles.areaChip,
                active && styles.areaChipActive,
                pressed && styles.chipPressed,
              ]}
              onPress={() => handleAreaPress(key)}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: active, busy: showSpinner }} {...webState({ selected: active, busy: showSpinner })}
              hitSlop={4}
            >
              {showSpinner ? (
                <ActivityIndicator size="small" color={color.onInk} style={styles.chipSpinner} />
              ) : null}
              <Text style={[styles.areaChipLabel, active && styles.areaChipLabelActive]}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Category chips — horizontal scroll */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.categoryRow}
        keyboardShouldPersistTaps="handled"
      >
        {CATEGORY_CHIPS.map(({ key, label, icon: Icon }) => {
          const active = key === category;
          return (
            <Pressable
              key={key}
              style={({ pressed }) => [
                styles.catChip,
                active && styles.catChipActive,
                pressed && styles.chipPressed,
              ]}
              onPress={() => handleCategoryPress(key)}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: active }} {...webState({ selected: active })}
              hitSlop={4}
            >
              <Icon size={16} strokeWidth={2.2} color={active ? brand.ink : brand.accent} />
              <Text style={[styles.catChipLabel, active && styles.catChipLabelActive]}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const CHIP_HEIGHT = 36;

const styles = StyleSheet.create({
  root: {
    // No ground of its own: the picture runs on between the chips, and each chip stands on its own ink.
    gap: 6,
    paddingVertical: space.xs,
  },
  areaRow: {
    flexDirection: 'row',
    gap: space.xs,
    paddingHorizontal: space.lg,
    flexWrap: 'wrap',
  },
  areaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: CHIP_HEIGHT,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(20,20,22,0.82)', // census-media §31.12: over a white image its label clears 4.5:1 on it, and the chosen chip 3:1 beside it
  },
  areaChipActive: {
    backgroundColor: brand.paper,
  },
  areaChipLabel: {
    ...voice.button, fontSize: 14,
    color: brand.paper,
  },
  areaChipLabelActive: {
    color: brand.ink,
  },
  categoryRow: {
    paddingHorizontal: space.lg,
    gap: space.xs,
    flexDirection: 'row',
    alignItems: 'center',
  },
  catChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: CHIP_HEIGHT,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(20,20,22,0.82)',
  },
  catChipActive: {
    backgroundColor: brand.orange,
  },
  catChipLabel: {
    ...voice.button, fontSize: 14,
    color: brand.paper,
  },
  catChipLabelActive: {
    color: brand.ink, // census-media §31.12: ink on the orange is 5.72:1; white was 3.14
  },
  chipPressed: {
    opacity: 0.72,
  },
  chipSpinner: {
    marginRight: space.xs,
  },
});
