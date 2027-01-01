/**
 * CityConfidenceBadge — subtle "local data depth" indicator for a city.
 *
 * Surfaces GET /api/compass/city-confidence honesty in the Compass UI:
 *   • deep      → "Deep local data"
 *   • moderate  → "Growing local data"
 *   • thin      → "Still learning this city" + a line that says so
 *
 * Small print: how much there is is told by the mark (three, two or one bar) and the words, not by a colour.
 *
 * The answer's own `note` is written for the assistant ("be upfront that …") and is never shown.
 *
 * Self-hides while loading, when no city is set, or when the fetch fails —
 * this is a trust signal, never a blocker.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { SignalHigh, SignalLow, SignalMedium, type LucideIcon } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { fetchCityConfidence, type CityConfidence } from '../../services/compass.ts';

interface Props {
  city?: string | null;
}

const TIER_LABELS: Record<CityConfidence['tier'], string> = {
  deep:     'Deep local data',
  moderate: 'Growing local data',
  thin:     'Still learning this city',
};

const TIER_MARKS: Record<CityConfidence['tier'], LucideIcon> = { deep: SignalHigh, moderate: SignalMedium, thin: SignalLow };

export function CityConfidenceBadge({ city }: Props) {
  const [conf, setConf] = useState<CityConfidence | null>(null);

  useEffect(() => {
    let cancelled = false;
    setConf(null);
    if (!city || !city.trim()) return;
    fetchCityConfidence(city)
      .then((r) => {
        if (!cancelled && r.ok && r.data) setConf(r.data);
      })
      .catch(() => { /* self-hide on failure */ });
    return () => { cancelled = true; };
  }, [city]);

  if (!conf) return null;

  const tier = (conf.tier === 'deep' || conf.tier === 'moderate' || conf.tier === 'thin')
    ? conf.tier
    : 'thin';
  const Mark = TIER_MARKS[tier];

  return (
    <View style={s.wrap} testID="city-confidence-badge">
      <Mark size={20} strokeWidth={2.6} color={brand.ink} />
      <View style={s.words}>
        <Text style={s.label}>{TIER_LABELS[tier]}</Text>
        {tier === 'thin' && (
          <Text style={s.note}>We know little about {city?.trim()} yet, so suggestions here are less certain.</Text>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flexDirection: 'row', gap: 9, width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, marginTop: 20 },
  words: { flex: 1, minWidth: 0 },
  label: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  note: { fontSize: 14, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary },
});
