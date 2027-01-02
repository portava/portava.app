/**
 * TripDestinationInfoCard
 *
 * Displays a concise overview of the trip's destination city on the trip
 * detail screen. Shows the destination city + country and any trip notes
 * that serve as a description. Tapping the card opens Discovery at the
 * destination city.
 *
 * Renders nothing when neither city nor notes are available.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { ArrowUpRight } from 'lucide-react-native';
import { router } from 'expo-router';
import { brand, corner, voice } from '../../theme/brand.ts';
import { SIDE, tripCard } from '../../features/trips/shared/tripLook.tsx';
import type { TripDetail } from '../../types/models.ts';

interface TripDestinationInfoCardProps {
  trip: TripDetail;
}

export function TripDestinationInfoCard({ trip }: TripDestinationInfoCardProps) {
  const city    = trip.destinationCity ?? null;
  const country = trip.destinationCountry ?? null;
  const notes   = (trip as any).tripNotes as string | null ?? null;

  if (!city && !notes) return null;

  const locationLabel = [city, country].filter(Boolean).join(', ');

  // Opens Discovery already filtered to the trip's destination city, rather
  // than leaving the app for an external maps link.
  function exploreOnMap() {
    if (!city) return;
    router.push({ pathname: '/(tabs)/discovery', params: { city } } as any);
  }

  // The whole card is tappable — the placeholder line previously sat outside
  // the Pressable, so tapping it (as opposed to the heading row) did nothing.
  return (
    <Pressable accessibilityLabel={[locationLabel, notes].filter(Boolean).join(", ")} accessibilityHint={city ? `Explore ${city} on the map` : undefined} style={({ pressed }) => [s.card, pressed && s.pressed]} onPress={exploreOnMap} disabled={!city} accessibilityRole="button">
      {/* Destination heading */}
      {locationLabel ? (
        <View style={s.headingRow}>
          <Text style={s.heading}>{locationLabel}</Text>
          {city ? <ArrowUpRight size={28} strokeWidth={2.3} color={brand.ink} /> : null}
        </View>
      ) : null}

      {/* Trip notes / city description */}
      {notes ? (
        <Text style={s.notes} numberOfLines={4}>{notes}</Text>
      ) : (
        city ? (
          <Text style={s.placeholder}>
            Tap to explore {city} on the map.
          </Text>
        ) : null
      )}
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: { marginHorizontal: SIDE, marginTop: 14, padding: 22, gap: 10, borderRadius: corner.card, backgroundColor: brand.orange },
  headingRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  heading: { ...voice.section, color: brand.ink, flex: 1 },
  notes: tripCard.body,
  placeholder: { ...tripCard.body, fontWeight: '600' },
  pressed: { opacity: 0.9, transform: [{ scale: 0.985 }] },
});
