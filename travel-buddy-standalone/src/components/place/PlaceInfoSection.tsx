/**
 * PlaceInfoSection — enriched location info card for detail screens.
 *
 * Renders: description, category, formatted address (tappable → Google Maps),
 * phone (tappable tel:), website (tappable), and opening hours (today + full
 * week expandable).
 *
 * Fields absent from the passed data are hidden entirely — no "N/A" rows.
 * A "Provisional. Verify on arrival." disclaimer appears below hours and
 * contact info sourced from third-party APIs.
 *
 * Usage:
 *   // Canonical place (all enriched fields available)
 *   <PlaceInfoSection place={canonicalPlace} />
 *
 *   // Gem / user-contributed (only user-entered data; no FSQ enrichment)
 *   <PlaceInfoSection description={gem.description} category={gem.category} />
 *
 *   // With FSQ enrichment + user description override
 *   <PlaceInfoSection place={canonicalPlace} description={userDesc} />
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet, Linking } from 'react-native';
import { Phone, Globe, MapPin, Clock, Tag, ChevronDown, ChevronUp } from 'lucide-react-native';
import { DetailRow, Section } from './PhotoPage.tsx'; import { brand } from '../../theme/brand.ts'; import { openablePlaceWebsite } from '../../lib/placeWebsite.ts';
import type { CanonicalPlace, NormalizedOpeningHours } from '../../types/canonicalPlace.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

// ── Day labels ────────────────────────────────────────────────────────────────

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ── Provisional disclaimer ────────────────────────────────────────────────────

const ProvisionalNote = () => <Text style={pi.provisional}>Provisional. Verify on arrival.</Text>;

// ── Hours block ───────────────────────────────────────────────────────────────

const span = (entry: { open: string; close: string }) => `${entry.open} to ${entry.close}`;

function HoursDisplay({ hours }: { hours: NormalizedOpeningHours }) {
  'use no memo'; const [expanded, setExpanded] = useState(false);
  const today = new Date().getDay();
  const todayEntry = hours.find((h) => h.dayOfWeek === today), Turn = expanded ? ChevronUp : ChevronDown;

  return (
    <View>
      <Pressable accessibilityState={{ expanded }} {...webState({ expanded })}
        style={({ pressed }) => [pi.row, pressed && pi.pressed]}
        onPress={() => setExpanded((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel={expanded ? 'Collapse opening hours' : 'Expand opening hours'} accessibilityValue={{ text: todayEntry ? `${DAY_NAMES[today]}: ${span(todayEntry)}` : 'Hours not available' }}
      >
        <Clock size={22} strokeWidth={2.2} color={brand.ink} />
        <Text style={pi.strong}>{todayEntry ? `${DAY_NAMES[today]}: ${span(todayEntry)}` : 'Hours not available'}</Text>
        <Turn size={20} strokeWidth={2.3} color={brand.ink} />
      </Pressable>

      {expanded && (
        <View style={pi.week}>
          {DAY_NAMES.map((dayName, dayIdx) => {
            const entry = hours.find((h) => h.dayOfWeek === dayIdx);
            const isToday = dayIdx === today;
            return (
              <View key={dayIdx} style={pi.day}>
                <Text style={[pi.dayName, isToday && pi.today]}>{dayName}</Text>
                <Text style={[pi.dayHours, isToday && pi.today]}>{entry ? span(entry) : 'Closed'}</Text>
              </View>
            );
          })}
        </View>
      )}

      <ProvisionalNote />
    </View>
  );
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface PlaceInfoSectionProps {
  /** Full canonical place — contact, hours, address sourced from FSQ / Google. */
  place?: CanonicalPlace | null;
  /** User-entered description override (e.g. gem description). */
  description?: string | null;
  /** Category override (e.g. gem category string). */
  category?: string | null;
  /**
   * When true, only renders the full opening-hours block + provisional note.
   * Use alongside PlaceCard (which already shows name, address, phone, website).
   * Defaults to false (renders all available fields).
   */
  supplemental?: boolean;
  /**
   * Individual enrichment overrides — take priority over `place` fields.
   * Use when you have FSQ contact data without a full CanonicalPlace (e.g.
   * event venue enrichment via /api/places/nearby-venue).
   */
  phone?: string | null;
  website?: string | null;
  openingHours?: NormalizedOpeningHours | null;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function PlaceInfoSection({ place, description, category, supplemental = false, phone: phoneProp, website: websiteProp, openingHours: openingHoursProp }: PlaceInfoSectionProps) {
  const desc    = description ?? place?.description ?? null;
  const cat     = category ?? (place?.category ? String(place.category).replace(/_/g, ' ') : null);
  const phone   = phoneProp ?? place?.phone ?? null;
  const website = openablePlaceWebsite(websiteProp ?? place?.website);
  const address = place?.formattedAddress ?? place?.address ?? null;
  const placeHours = place?.openingHours && place.openingHours.length > 0 ? place.openingHours : null;
  const hours   = (openingHoursProp && openingHoursProp.length > 0) ? openingHoursProp : placeHours;

  // Supplemental mode: only full hours (PlaceCard handles the rest of the fields)
  if (supplemental) {
    if (!hours) return null;
    return <Section title="Opening hours"><HoursDisplay hours={hours} /></Section>;
  }

  const hasContent = !!(desc || cat || phone || website || address || hours);
  if (!hasContent) return null;

  const hasContactInfo = !!(phone || website);

  return (
    <View>
      {desc ? <Text style={pi.desc}>{desc}</Text> : null}

      {cat ? <DetailRow icon={Tag} title={cat.charAt(0).toUpperCase() + cat.slice(1)} /> : null}

      {/* Address — tappable → opens Google Maps */}
      {address ? (
        <DetailRow icon={MapPin} title={address} accessibilityLabel={`Open ${address} in maps`}
          onPress={() => {
            const q = encodeURIComponent(address);
            Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${q}`).catch(() => {});
          }} />
      ) : null}

      {/* Phone — tappable tel: link */}
      {phone ? <DetailRow icon={Phone} title={phone} accessibilityLabel={`Call ${phone}`} onPress={() => Linking.openURL(`tel:${phone}`).catch(() => {})} /> : null}

      {/* Website — opens in-app browser via Linking */}
      {website ? (
        <DetailRow icon={Globe} title={website.replace(/^https?:\/\/(www\.)?/, '')} accessibilityLabel="Open website" value={website.replace(/^https?:\/\/(www\.)?/, '')}
          onPress={() => Linking.openURL(website).catch(() => {})} />
      ) : null}

      {/* Provisional disclaimer — shown when contact info is from third-party API */}
      {hasContactInfo ? <ProvisionalNote /> : null}

      {/* Opening hours — today + expandable full week */}
      {hours ? <HoursDisplay hours={hours} /> : null}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const pi = StyleSheet.create({
  desc: { fontSize: 18, lineHeight: 27, letterSpacing: -0.3, color: brand.ink, marginBottom: 8 },
  // As a DetailRow, whose spoken label cannot say that it is open.
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52, paddingVertical: 12 },
  pressed: { opacity: 0.7 },
  strong: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, fontVariant: ['tabular-nums'] },
  provisional: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary, marginLeft: 36, marginBottom: 6 },
  week: { marginLeft: 36, paddingBottom: 12, gap: 8 },
  day: { flexDirection: 'row', justifyContent: 'space-between', gap: 16 },
  dayName: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  dayHours: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, fontVariant: ['tabular-nums'] },
  today: { color: brand.ink, fontWeight: '800' },
});
