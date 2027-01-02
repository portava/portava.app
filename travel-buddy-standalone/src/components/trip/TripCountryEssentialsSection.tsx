/**
 * TripCountryEssentialsSection — "Good to know" card per destination country.
 *
 * Renders plug types, voltage/frequency, drive side, and emergency numbers
 * for each destination country that has coverage. Countries without coverage
 * are silently skipped.
 *
 * Returns null when:
 *   - the service returns null (feature flag off)
 *   - no destination has coverage
 *
 * SAFETY: the `disclaimer` field is ALWAYS rendered alongside emergency
 * numbers — it is a non-negotiable safety notice.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Car, Plug } from 'lucide-react-native';
import { getTripEssentials, type TripEssentialsItem, type CountryEssentials } from '../../services/countryEssentials.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { SIDE, tripCard } from '../../features/trips/shared/tripLook.tsx';
import { COUNTRY_DICTIONARY } from '../../platform/input-assistance/data/countries.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────

/** The server names a country by its code. */
const countryName = (code: string) => COUNTRY_DICTIONARY.find((c) => c.code === code)?.label ?? code;

function plugHint(plugTypes: string[]): string {
  if (!plugTypes.length) return '';
  const list = plugTypes.join(', ');
  // Simple adapter hint: if any non-universal type is present, recommend an adapter.
  return `Type ${list}. Bring a universal adapter`;
}

function driveLabel(side: string | null): string {
  if (!side) return '';
  return side === 'left' ? 'Drives on the left' : 'Drives on the right';
}

// ── Sub-components ────────────────────────────────────────────────────────────

function EssentialsCard({ item }: { item: TripEssentialsItem }) {
  const { essentials } = item, country = countryName(item.country);
  if (!essentials) return null;
  const e: CountryEssentials = essentials;

  return (
    <View style={styles.card} accessibilityLabel={`Good to know, ${country}`}>
      <Text accessibilityRole="header" style={styles.cardTitle}>{country}</Text>
      <View style={styles.facts}>

      {/* Plug / power */}
      {(e.plugTypes.length > 0 || e.voltage != null || e.frequency != null) && (
        <View style={[styles.fact, styles.wide]}>
          <Plug size={26} strokeWidth={2.1} color={brand.ink} />
          <View>
            {e.plugTypes.length > 0 && (
              <Text style={styles.rowPrimary}>{plugHint(e.plugTypes)}</Text>
            )}
            {(e.voltage != null || e.frequency != null) && (
              <Text style={styles.rowSecondary}>
                {[
                  e.voltage != null ? `${e.voltage}V` : null,
                  e.frequency != null ? `${e.frequency}Hz` : null,
                ].filter(Boolean).join(' / ')}
              </Text>
            )}
          </View>
        </View>
      )}

      {/* Drive side */}
      {e.driveSide && (
        <View style={styles.fact}>
          <Car size={26} strokeWidth={2.1} color={brand.ink} />
          <Text style={styles.rowPrimary}>
            {driveLabel(e.driveSide)}
          </Text>
        </View>
      )}
      </View>

      {/* Emergency numbers */}
      {(e.emergency.all || e.emergency.police || e.emergency.ambulance || e.emergency.fire) && (
        <View style={styles.emergencyBlock}>
          <Text style={styles.emergencyTitle}>
            Emergency numbers
          </Text>
          <View style={styles.emergencyNumbers}>
            {e.emergency.all && (
              <Text style={styles.emergencyNum}>All: <Text style={styles.emergencyNumBold}>{e.emergency.all}</Text></Text>
            )}
            {e.emergency.police && (
              <Text style={styles.emergencyNum}>Police: <Text style={styles.emergencyNumBold}>{e.emergency.police}</Text></Text>
            )}
            {e.emergency.ambulance && (
              <Text style={styles.emergencyNum}>Ambulance: <Text style={styles.emergencyNumBold}>{e.emergency.ambulance}</Text></Text>
            )}
            {e.emergency.fire && (
              <Text style={styles.emergencyNum}>Fire: <Text style={styles.emergencyNumBold}>{e.emergency.fire}</Text></Text>
            )}
          </View>
          {/* ALWAYS render disclaimer for emergency sections — safety requirement */}
          <Text style={styles.disclaimer} accessibilityRole="text">
            {e.disclaimer}
          </Text>
        </View>
      )}
    </View>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

interface Props {
  tripId: string;
  /** Called once after the fetch resolves — true when at least one country has coverage. */
  onLoad?: (hasContent: boolean) => void;
}

export function TripCountryEssentialsSection({ tripId, onLoad }: Props) {
  const [items, setItems] = useState<TripEssentialsItem[] | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    getTripEssentials(tripId).then((res) => {
      if (!cancelled) {
        setItems(res);
        const covered = Array.isArray(res) ? res.filter((i) => i.essentials != null) : [];
        onLoad?.(covered.length > 0);
      }
    });
    return () => { cancelled = true; };
  }, [tripId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Loading or flag off
  if (items == null) return null;

  // Filter to countries with coverage
  const covered = items.filter((i) => i.essentials != null);
  if (covered.length === 0) return null;

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>Good to know</Text>
      {covered.map((item) => (
        <EssentialsCard key={item.country} item={item} />
      ))}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  section: { paddingHorizontal: SIDE, marginTop: 32 },
  sectionTitle: { ...voice.section, color: brand.ink },
  card: { marginTop: 12, gap: 10 },
  cardTitle: { ...displayText(34), color: brand.ink },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  fact: { flexGrow: 1, flexShrink: 1, flexBasis: 130, minHeight: 124, justifyContent: 'space-between', gap: 18, padding: 18, borderRadius: corner.tile, backgroundColor: brand.soft },
  wide: { flexGrow: 2, flexBasis: 170 },
  rowPrimary: tripCard.title,
  rowSecondary: tripCard.detail,
  // Calm, large and complete: this is what somebody reads when something has gone wrong.
  emergencyBlock: { padding: 20, borderRadius: corner.tile, backgroundColor: brand.tint, gap: 8 },
  emergencyTitle: { ...voice.card, color: brand.ink },
  emergencyNumbers: { gap: 2 },
  emergencyNum: { ...tripCard.body, fontSize: 17, lineHeight: 32 },
  emergencyNumBold: { fontSize: 24, lineHeight: 32, fontWeight: '800', letterSpacing: -0.6, fontVariant: ['tabular-nums'], color: brand.ink },
  disclaimer: { ...tripCard.body, fontSize: 15, lineHeight: 21 },
});
