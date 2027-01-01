/**
 * LocationChip — reusable location label component.
 *
 * Variants:
 *   current_city      — "Cebu City"
 *   neighborhood      — "Lahug, Cebu City"
 *   near_me           — "Near me"
 *   trip_city         — "Going to Tokyo"
 *   approx_distance   — "~3 km"
 *   location_hidden   — "Location hidden"
 *   exact_private     — "Exact location private"
 *   no_location       — (renders nothing)
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MapPin, Navigation, EyeOff, Lock } from 'lucide-react-native';
import { brand } from '../theme/brand.ts';

export type LocationChipVariant =
  | 'current_city'
  | 'neighborhood'
  | 'near_me'
  | 'trip_city'
  | 'approx_distance'
  | 'location_hidden'
  | 'exact_private'
  | 'no_location';

export interface LocationChipProps {
  variant: LocationChipVariant;
  /** Primary label text (city name, distance string, etc.) */
  label?: string;
  /** Secondary label (district for neighborhood variant) */
  sublabel?: string;
  /** Chip size */
  size?: 'sm' | 'md';
  /** Muted style for secondary contexts */
  muted?: boolean;
}

export function LocationChip({
  variant,
  label,
  sublabel,
  size = 'sm',
  muted = false,
}: LocationChipProps) {
  if (variant === 'no_location') return null;

  const isSm = size === 'sm';
  const iconSize = isSm ? 14 : 16;
  const fontSize = isSm ? 13 : 14;

  const { Icon, text, iconColor, textColor } = resolveAppearance(variant, label, sublabel, muted);

  return (
    <View style={[styles.chip, isSm ? styles.chipSm : styles.chipMd]}>
      <Icon size={iconSize} strokeWidth={2.3} color={iconColor} />
      <Text style={[styles.label, { fontSize, color: textColor }]} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

// ── Appearance resolver ───────────────────────────────────────────────────────

function resolveAppearance(
  variant: LocationChipVariant,
  label?: string,
  sublabel?: string,
  muted?: boolean,
) {
  const muteColor = brand.secondary;

  switch (variant) {
    case 'current_city':
      return {
        Icon: MapPin,
        text: label ?? 'Unknown city',
        iconColor: muted ? brand.secondary : brand.orange,
        textColor: brand.secondary,
      };

    case 'neighborhood':
      return {
        Icon: MapPin,
        text: sublabel && label ? `${sublabel}, ${label}` : (label ?? sublabel ?? 'Neighborhood'),
        iconColor: muted ? brand.secondary : brand.ink,
        textColor: brand.secondary,
      };

    case 'near_me':
      return {
        Icon: Navigation,
        text: 'Near me',
        iconColor: muted ? brand.secondary : brand.orange,
        textColor: brand.secondary,
      };

    case 'trip_city':
      return {
        Icon: MapPin,
        text: label ? `Going to ${label}` : 'Trip destination',
        iconColor: muted ? brand.secondary : brand.ink,
        textColor: brand.secondary,
      };

    case 'approx_distance':
      return {
        Icon: Navigation,
        text: label ?? 'Nearby',
        iconColor: muteColor,
        textColor: muteColor,
      };

    case 'location_hidden':
      return {
        Icon: EyeOff,
        text: 'Location hidden',
        iconColor: brand.secondary,
        textColor: brand.secondary,
      };

    case 'exact_private':
      return {
        Icon: Lock,
        text: 'Exact location private',
        iconColor: brand.secondary,
        textColor: brand.secondary,
      };

    default:
      return {
        Icon: MapPin,
        text: label ?? '',
        iconColor: muteColor,
        textColor: muteColor,
      };
  }
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  chipSm: { paddingVertical: 0 },
  chipMd: { paddingVertical: 2 },
  label: { fontWeight: '600', letterSpacing: -0.1, fontVariant: ['tabular-nums'], flexShrink: 1 },
});
