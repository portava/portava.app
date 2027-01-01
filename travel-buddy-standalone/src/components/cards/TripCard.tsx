/**
 * TripCard — shared card for the trips list.
 * Cover image, title, date range, crew count, status badge.
 *
 * Image priority: coverUrl (user/provider) → landmark category fallback asset.
 * The card is NEVER a blank grey rectangle.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { MapPin, CalendarDays, Users } from 'lucide-react-native';
import { CachedImage } from '../CachedImage.tsx';
import { useEntityHeaderImage } from '../../hooks/useEntityHeaderImage.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { layout } from '../../theme/tokens.ts';
import { tripStatusLabel, deriveTripDisplayStatus } from '../../lib/tripStatus.ts';
import { formatTripDateRange } from '../../lib/tripDateFormat.ts';

export interface TripCardProps {
  id: string;
  title: string;
  destinationCity: string;
  destinationCountry?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  timezone?: string | null;
  status: string;
  coverUrl?: string | null;
  memberCount?: number | null;
  onPress: () => void;
}

export function TripCard({
  title, destinationCity, destinationCountry, startDate, endDate,
  status, timezone, coverUrl, memberCount, onPress,
}: TripCardProps) {
  'use no memo'; const [imgFailed, setImgFailed] = useState(false);
  const displayStatus = deriveTripDisplayStatus(status, endDate, timezone);
  const statusLabel = tripStatusLabel(displayStatus);
  const destination = destinationCountry
    ? `${destinationCity}, ${destinationCountry}`
    : destinationCity;
  const dateRange = formatTripDateRange(startDate, endDate);

  // Resolves: coverUrl → landmark category fallback (bundled asset).
  // Never returns null — the category fallback ensures an image is always shown.
  const resolvedImageUrl = useEntityHeaderImage({
    url: coverUrl,
    entityType: 'trip',
    // Trips have no semantic category — 'landmark' gives an attractive travel image.
    category: 'landmark',
  });

  return (
    <Pressable
      style={({ pressed }) => [styles.card, pressed && { opacity: layout.pressedOpacity }]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${destination}`} accessibilityValue={{ text: [statusLabel, dateRange, !!memberCount && memberCount > 0 && `${memberCount} member${memberCount !== 1 ? 's' : ''}`].filter(Boolean).join(', ') }}
    >
      {/* Cover image — always shown; falls through to bundled fallback asset */}
      {resolvedImageUrl && !imgFailed ? (
        <CachedImage
          source={{ uri: resolvedImageUrl }}
          style={styles.cover}
          resizeMode="cover"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <View style={[styles.cover, styles.coverFallback]}>
          <MapPin size={30} color={brand.accent} strokeWidth={2.1} />
          <Text style={styles.coverFallbackText} numberOfLines={1}>{destinationCity}</Text>
        </View>
      )}

      {/* Status badge overlay */}
      <View style={styles.statusBadge}>
        <Text style={styles.statusText}>{statusLabel}</Text>
      </View>

      <View style={styles.body}>
        <Text style={styles.title} numberOfLines={2}>{title}</Text>

        <View style={styles.metaRow}>
          <MapPin size={18} strokeWidth={2.1} color={brand.ink} />
          <Text style={styles.meta} numberOfLines={1}>{destination}</Text>
        </View>

        <View style={styles.metaRow}>
          <CalendarDays size={18} strokeWidth={2.1} color={brand.ink} />
          <Text style={styles.meta}>{dateRange}</Text>
        </View>

        {memberCount != null && memberCount > 0 ? (
          <View style={styles.metaRow}>
            <Users size={18} strokeWidth={2.1} color={brand.ink} />
            <Text style={styles.meta}>{memberCount} member{memberCount !== 1 ? 's' : ''}</Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: corner.card, overflow: 'hidden', marginBottom: 16, backgroundColor: brand.soft },
  cover: { width: '100%', height: 210 },
  coverFallback: { backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center', gap: 8 },
  coverFallbackText: { ...voice.card, color: brand.paper },
  statusBadge: { position: 'absolute', top: 14, left: 14, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: brand.paper },
  statusText: { fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  body: { padding: 20, gap: 6 },
  title: { fontSize: 25, lineHeight: 28, fontWeight: '900', letterSpacing: -1, color: brand.ink, marginBottom: 4 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  meta: { flex: 1, fontSize: 16, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary },
});
