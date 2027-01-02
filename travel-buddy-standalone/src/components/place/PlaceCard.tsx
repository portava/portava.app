/**
 * PlaceCard — what is known of a canonical place, under its photograph on the /place/[id] detail screen.
 *
 * Renders:
 *   - Open or closed, price, provider rating and traveler score in large print
 *     (the two ratings stay TWO separate labeled numbers, never merged into one)
 *   - Status badge when status !== 'active'
 *   - Description
 *   - Today's hours, address (tappable → opens map), phone (tappable tel: link), website
 *   - Booking URL button (when present)
 *   - Gallery images (from galleryImages)
 *   - Amenities list
 *   - Attribution footer: one Text per entry in attribution[]
 *
 * The photograph and the name are the page's own (PhotoPage). When place is null, renders nothing.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet, Linking } from 'react-native';
import { Check, MapPin, Phone, Globe, Clock, ExternalLink } from 'lucide-react-native';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';
import { brand, voice } from '../../theme/brand.ts';
import { PlaceStatusBadge } from './PlaceStatusBadge.tsx';
import { DetailRow, Facts, Section, Words, type Fact } from './PhotoPage.tsx';
import { Mosaic } from './Mosaic.tsx';
import type { CanonicalPlace, NormalizedOpeningHours, PriceLevel } from '../../types/canonicalPlace.ts';
import { listedHoursText } from '../../features/discovery/listedHours.ts'; import { openablePlaceWebsite } from '../../lib/placeWebsite.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

// ── Price level labels ────────────────────────────────────────────────────────

const PRICE_LABELS: Record<PriceLevel, string> = {
  free:          'Free',
  inexpensive:   '$',
  moderate:      '$$',
  expensive:     '$$$',
  very_expensive:'$$$$',
};

// ── Hours helpers ─────────────────────────────────────────────────────────────

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function getTodayHours(hours: NormalizedOpeningHours | null | undefined): { open: string; close: string } | null {
  if (!hours || hours.length === 0) return null;
  const today = new Date().getDay();
  return hours.find((h) => h.dayOfWeek === today) ?? null;
}

function formatTodayHoursLabel(hours: NormalizedOpeningHours): string {
  const today = new Date().getDay();
  const entry = hours.find((h) => h.dayOfWeek === today);
  if (!entry) return 'Hours not available';
  return listedHoursText(`${DAY_NAMES[today]} ${entry.open} to ${entry.close}`); // lead ruling D-67: stored hours are a listing, never a live check
}

// ── Open map helper ───────────────────────────────────────────────────────────

export function openInMap(place: CanonicalPlace) {
  if (place.coordinates.lat != null && place.coordinates.lng != null) {
    const url = `https://www.google.com/maps/search/?api=1&query=${place.coordinates.lat},${place.coordinates.lng}`;
    Linking.openURL(url).catch(() => {});
  } else if (place.formattedAddress || place.address) {
    const q = encodeURIComponent(place.formattedAddress ?? place.address ?? place.name);
    Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${q}`).catch(() => {});
  }
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface PlaceCardProps {
  place: CanonicalPlace | null;
}

// ── Component ─────────────────────────────────────────────────────────────────

const plain = (words: string) => { const said = words.replace(/_/g, ' '); return said.charAt(0).toUpperCase() + said.slice(1); };

export function PlaceCard({ place }: PlaceCardProps) {
  'use no memo'; if (!place) return null;

  const hasBothRatings = place.rating != null && place.travelerScore != null;
  const todayHours = getTodayHours(place.openingHours);
  const displayAddress = place.formattedAddress ?? place.address;
  const website = openablePlaceWebsite(place.website), booking = openablePlaceWebsite(place.bookingUrl);

  const facts: Fact[] = [];
  // Not for a place that nobody has confirmed. It is a flag stored with the place: "right now" belongs to a live check only (lead ruling D-67).
  if (place.isOpenNow != null && place.status !== 'unverified') facts.push({ value: place.isOpenNow ? 'Open' : 'Closed', label: 'as listed' });
  // Ratings are separate labeled numbers, never blended.
  if (place.rating != null) {
    const count = place.reviewCount != null ? ` (${place.reviewCount.toLocaleString()})` : '';
    facts.push({ value: place.rating.toFixed(1), label: `${hasBothRatings ? `${place.ratingProvider ?? 'Provider'} rating` : 'Rating'}${count}` });
  }
  if (place.travelerScore != null) facts.push({ value: place.travelerScore.toFixed(1), label: 'Traveler score' });
  if (place.priceLevel) facts.push({ value: PRICE_LABELS[place.priceLevel], label: 'price level' });

  return (
    <View>
      <Facts facts={facts} />
      {place.status !== 'active' ? <View style={pc.badge}><PlaceStatusBadge status={place.status} /></View> : null}

      {place.description ? <Section title="What it is like"><Words>{place.description}</Words></Section> : null}

      <Section title="Before you go">
        {place.openingHours ? (
          <DetailRow icon={Clock}>
            <Text style={todayHours ? pc.strong : pc.missing}>{todayHours ? formatTodayHoursLabel(place.openingHours) : 'Hours not available'}</Text>
          </DetailRow>
        ) : null}

        {place.neighborhood || displayAddress ? (
          <DetailRow icon={MapPin} title={displayAddress ?? place.neighborhood ?? undefined} note={(displayAddress && place.neighborhood) || undefined} onPress={() => openInMap(place)}
            accessibilityLabel={`Open ${displayAddress ?? place.neighborhood} in maps`} value={spokenValue(displayAddress && place.neighborhood).text} />
        ) : (
          <DetailRow icon={MapPin}><Text style={pc.missing}>Address unavailable</Text></DetailRow>
        )}

        {/* Hidden when not available. */}
        {place.phone ? <DetailRow icon={Phone} title={place.phone} onPress={() => Linking.openURL(`tel:${place.phone}`).catch(() => {})} testID="place-card-phone" /> : null}

        {place.website && website ? (
          <DetailRow icon={Globe} title={place.website.replace(/^https?:\/\/(www\.)?/, '')} onPress={() => Linking.openURL(website).catch(() => {})} />
        ) : null}

        {booking ? (
          <Pressable style={({ pressed }) => [pc.booking, pressed && pc.pressed]} onPress={() => Linking.openURL(booking).catch(() => {})} accessibilityRole="button">
            <ExternalLink size={19} strokeWidth={2.3} color={brand.paper} />
            <Text style={pc.bookingText}>Book Now</Text>
          </Pressable>
        ) : null}

        {/* Attribution — always rendered, one Text per entry, by the facts it stands for */}
        {place.attribution.length > 0 ? (
          <View testID="place-attribution-footer" style={pc.attributions}>
            {place.attribution.map((attr, i) => <Text key={i} style={pc.attribution} testID={`place-attribution-${i}`}>{attr}</Text>)}
          </View>
        ) : null}
      </Section>

      {place.galleryImages && place.galleryImages.length > 0 ? (
        <Section title="Photos">
          <Mosaic items={[...new Set(place.galleryImages)].slice(0, 8)} keyOf={(url) => url}>
            {(url, { width, height }) => <DisplayMediaImage uri={url} width={width} height={height} resizeMode="cover" alt={`${place.name} photo ${place.galleryImages!.indexOf(url) + 1}`} />}
          </Mosaic>
        </Section>
      ) : null}

      {place.amenities && place.amenities.length > 0 ? (
        <Section title="Amenities">
          <View style={pc.amenities}>
            {place.amenities.map((amenity) => (
              <View key={amenity} style={pc.amenity}><Check size={18} strokeWidth={2.6} color={brand.ink} /><Text style={pc.amenityText}>{plain(amenity)}</Text></View>
            ))}
          </View>
        </Section>
      ) : null}

    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const pc = StyleSheet.create({
  badge: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 18 },
  strong: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  missing: { fontSize: 17, lineHeight: 23, letterSpacing: -0.35, color: brand.secondary },
  booking: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, minHeight: 54, borderRadius: 27, marginTop: 12, paddingHorizontal: 24, backgroundColor: brand.ink },
  bookingText: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  amenities: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 14 },
  amenity: { width: '50%', flexDirection: 'row', alignItems: 'center', gap: 9, paddingRight: 12 },
  amenityText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  attributions: { marginTop: 10 },
  attribution: { ...voice.print, fontSize: 13, lineHeight: 18, color: brand.secondary },
});
