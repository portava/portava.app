/**
 * BeforeYouGoSection — entry rules and country facts, in the chapter "Before
 * you go" of every trip detail screen.
 *
 * Groups TripEntrySection (visa / entry requirements) and
 * TripCountryEssentialsSection (plugs, drive side, emergency numbers). The page
 * draws the heading of the chapter, always, so travellers can't miss the info.
 *
 * Shows a helpful passport-setup nudge when both
 * sub-sections report they have no content (feature flag off, no passport, or
 * country not yet covered).
 */
import React, { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { brand, voice } from '../../theme/brand.ts';
import { tripCard } from '../../features/trips/shared/tripLook.tsx';
import { TripEntrySection } from './TripEntrySection.tsx';
import { TripCountryEssentialsSection } from './TripCountryEssentialsSection.tsx';

interface Props {
  tripId: string;
}

export function BeforeYouGoSection({ tripId }: Props) {
  // Track whether each sub-section has finished loading and has content.
  const [entryLoaded,      setEntryLoaded]      = useState(false);
  const [essentialsLoaded, setEssentialsLoaded] = useState(false);
  const [entryHas,         setEntryHas]         = useState(false);
  const [essentialsHas,    setEssentialsHas]    = useState(false);

  const bothLoaded    = entryLoaded && essentialsLoaded;
  const hasAnyContent = entryHas || essentialsHas;

  return (
    <View>
      {/* ── Sub-sections fill in asynchronously ─────────────────────── */}
      <TripEntrySection
        tripId={tripId}
        onLoad={(has) => { setEntryLoaded(true); setEntryHas(has); }}
      />
      <TripCountryEssentialsSection
        tripId={tripId}
        onLoad={(has) => { setEssentialsLoaded(true); setEssentialsHas(has); }}
      />

      {/* ── Fallback — only when both have finished loading with nothing ─ */}
      {bothLoaded && !hasAnyContent && (
        <View style={styles.fallback}>
          <Text accessibilityRole="header" style={styles.fallbackTitle}>Passport &amp; entry info</Text>
          <Text style={styles.fallbackSub}>
            Add a passport in your profile to see visa and entry requirements for
            this destination. Country-specific travel info (plug types, emergency
            numbers) is being added for more destinations over time.
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fallback: { ...tripCard.wrap, paddingVertical: 20, paddingHorizontal: 20, gap: 8 },
  fallbackTitle: { ...voice.section, color: brand.ink },
  fallbackSub: tripCard.body,
});
