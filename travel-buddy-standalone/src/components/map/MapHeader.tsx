/**
 * MapHeader — the §3 Live Map / Map Home header.
 *
 * §3, verbatim: "Header: menu, current city/area selector, search, layers."
 *
 * Four affordances, in that order, on one row that floats over the map canvas.
 * §3 also says "Map canvas dominates the screen", so this is a translucent bar
 * rather than an opaque navigation chrome that eats the top of the viewport.
 *
 * DARK-MODE-FIRST (§4)
 * ====================
 * "Near-black/navy interface chrome and subdued geographic base." The tokens in
 * theme/tokens.ts are the app's light editorial palette; the map is the one
 * surface that inverts, and its dark values live in theme/mapChrome.ts. This
 * component takes them from there rather than retyping hex codes, so the header
 * restyles with the rest of the map chrome instead of drifting away from it.
 *
 * It is one round field: search, the city in large print, layers. The menu stands at its start when the screen has one.
 * The full map has none: there the button did what "Back" does, and "Back" (MapTopControls) stands beside the field,
 * which begins after it (`besideBack`).
 *
 * WHAT THIS COMPONENT DOES NOT DO
 * ===============================
 * Nothing. It is presentational to the point of being boring, on purpose:
 *   - no navigation (every affordance is a callback prop),
 *   - no API calls, no geocoding, no "which city am I in" resolution,
 *   - no storage, no AsyncStorage, no layer preferences,
 *   - no state beyond React's own press feedback.
 *
 * The city name is RESOLVED ELSEWHERE and passed in. When it is null the header
 * says so honestly ("Choose a city") rather than inventing a placeholder that
 * reads like a real answer — §39's rule for map objects applies just as much to
 * chrome: do not display a claim you cannot support.
 *
 * STACKING (see the header of MapTopControls.tsx)
 * ==============================================
 * MapHeader owns the top strip; MapTopControls floats BELOW it. Both are
 * absolutely positioned and both take an explicit inset rather than calling
 * useSafeAreaInsets themselves, so the screen decides the ladder in one place:
 *
 *     <MapHeader topInset={insets.top} />
 *     <MapFilterChips topInset={mapHeaderStackOffset(insets.top)} />
 *     <MapTopControls topInset={mapHeaderStackOffset(insets.top) + MAP_FILTER_CHIPS_HEIGHT} />
 *
 * `mapHeaderStackOffset` is exported for exactly that sum. This component sits at
 * zIndex 30, one rung above MapTopControls' 20, because a header must never be
 * overlapped by the controls that hang beneath it.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, Layers, Menu, Search } from 'lucide-react-native';
import { dot, radius, maxTextScale } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { MAP_EDGE, MAP_GAP, mapInk, mapLook } from './mapLook.ts';
import { mapChrome } from '../../theme/mapChrome.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

/**
 * The bar's own height, excluding the safe-area inset and the gap beneath it.
 * Exported so the screen can offset whatever floats below without measuring.
 */
export const MAP_HEADER_HEIGHT = 52;

/** Gap between the bar and the next floating row. */
export const MAP_HEADER_GAP = 8;

/**
 * What the screen should pass as MapTopControls' `topInset` so the controls
 * clear this header instead of drawing over it.
 */
export function mapHeaderStackOffset(safeAreaTop: number): number {
  return safeAreaTop + MAP_HEADER_HEIGHT + MAP_HEADER_GAP;
}

/** Shown in place of the city name when nothing has resolved yet. */
export const CITY_PLACEHOLDER_LABEL = 'Choose a city';

export interface MapHeaderProps {
  /**
   * The current city / area, already resolved by the screen. `null` means "not
   * known yet" — the selector renders an honest placeholder and stays tappable
   * so the user can pick one.
   */
  city: string | null;
  /**
   * Optional finer-grained area within the city (a district, a neighbourhood).
   * Shown as a second line only when it is present AND differs from the city.
   */
  area?: string | null;
  /** Safe-area top inset. The screen owns useSafeAreaInsets, not this bar. */
  topInset?: number;
  /** Tap the hamburger. Without it there is none. */
  onMenuPress?: () => void;
  /** Leaves the start of the row to the round "Back" button of MapTopControls, which is as tall as this field. */
  besideBack?: boolean;
  /** Tap the city/area selector. */
  onCityPress?: () => void;
  /** Tap search. */
  onSearchPress?: () => void;
  /** Tap layers — opens the §16 Layers / Legend sheet. */
  onLayersPress?: () => void;
  /**
   * How many layers are currently switched on by an explicit user choice.
   * Renders a small dot on the Layers button so a user who has customised
   * their map can see that at a glance. Omit or 0 for no dot.
   */
  customisedLayerCount?: number;
}

function IconButton({
  label,
  onPress,
  children,
  badge,
}: {
  label: string;
  onPress?: () => void;
  children: React.ReactNode;
  badge?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={label} accessibilityValue={spokenValue(badge && 'Changed')}
      style={({ pressed }) => [s.iconBtn, pressed && s.pressed]}
    >
      {children}
      {badge ? <View style={s.badgeDot} /> : null}
    </Pressable>
  );
}

export function MapHeader({
  city,
  area,
  topInset = 0,
  onMenuPress,
  besideBack = false,
  onCityPress,
  onSearchPress,
  onLayersPress,
  customisedLayerCount = 0,
}: MapHeaderProps) {
  const hasCity = typeof city === 'string' && city.trim() !== '';
  const cityLabel = hasCity ? (city as string).trim() : CITY_PLACEHOLDER_LABEL;
  const areaLabel =
    typeof area === 'string' && area.trim() !== '' && area.trim() !== cityLabel
      ? area.trim()
      : null;

  return (
    <View style={[s.container, besideBack && s.besideBack, { top: topInset }]} pointerEvents="box-none">
      <View style={s.bar}>
        {/* ☰ Menu */}
        {onMenuPress ? <IconButton label="Open menu" onPress={onMenuPress}>
          <Menu size={21} color={mapInk.words} strokeWidth={2.3} />
        </IconButton> : null}

        {/* Search */}
        <IconButton label="Search the map" onPress={onSearchPress}>
          <Search size={21} color={mapInk.words} strokeWidth={2.4} />
        </IconButton>

        {/* Current city / area selector */}
        <Pressable
          onPress={onCityPress}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={
            hasCity ? `Current area: ${cityLabel}. Change city or area` : 'Choose a city or area'
          } accessibilityValue={spokenValue(areaLabel)}
          style={({ pressed }) => [s.citySelector, pressed && s.pressed]}
        >
          <View style={s.cityText}>
            <Text
              style={[s.cityName, !hasCity && s.cityNamePlaceholder]}
              numberOfLines={1} maxFontSizeMultiplier={areaLabel ? maxTextScale.tight : maxTextScale.control}
            >
              {cityLabel}
            </Text>
            {areaLabel ? (
              <Text style={s.areaName} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.tight}>
                {areaLabel}
              </Text>
            ) : null}
          </View>
          <ChevronDown size={19} color={mapInk.quiet} strokeWidth={2.4} />
        </Pressable>

        {/* Layers */}
        <IconButton
          label="Layers and legend"
          onPress={onLayersPress}
          badge={customisedLayerCount > 0}
        >
          <Layers size={21} color={mapInk.words} strokeWidth={2.2} />
        </IconButton>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    position: 'absolute',
    left: MAP_EDGE,
    right: MAP_EDGE,
    // Above MapTopControls (20) so the controls hang beneath the header
    // rather than over it.
    zIndex: 30,
  },
  besideBack: { left: MAP_EDGE + MAP_HEADER_HEIGHT + MAP_GAP },
  bar: {
    height: MAP_HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: mapChrome.surface,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: mapChrome.hairlineStrong,
    paddingHorizontal: 5,
    ...mapChrome.float,
  },
  iconBtn: {
    // 44 is the HIG minimum touch target — deliberately not an `icon` token,
    // which sizes glyphs (14-26), not touch targets.
    minWidth: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
  pressed: mapLook.pressed,
  citySelector: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    minHeight: 44,
    paddingLeft: 2,
    paddingRight: 6,
  },
  cityText: {
    flexShrink: 1,
  },
  cityName: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: '800',
    letterSpacing: -0.55,
    color: mapInk.words,
  },
  cityNamePlaceholder: {
    color: mapInk.quiet,
    fontWeight: '700',
  },
  areaName: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: -0.1,
    color: mapInk.quiet,
  },
  badgeDot: {
    position: 'absolute',
    top: 9,
    right: 9,
    width: dot.s8,
    height: dot.s8,
    borderRadius: dot.s8 / 2,
    backgroundColor: brand.orange,
  },
});
