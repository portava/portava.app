/**
 * app/passport/country/[country].tsx
 *
 * Shows the current user's stamps for a single country, entered from the
 * passport country pin on the full-screen map.  The back button returns
 * the user to wherever they came from (the map).
 *
 * Below the stamp grid a "Good to know" section shows country essentials
 * (plug types, voltage, drive side, emergency numbers) when available.
 * The disclaimer is always rendered alongside emergency numbers.
 */
import React, { useState, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Zap, Car, type LucideIcon } from 'lucide-react-native';
import { getMyPassportStamps } from '../../../src/services/passportStamps.ts';
import type { PassportStampNew } from '../../../src/services/passportStamps.ts';
import { BookPage, BookRow, BookSection, BookWaiting } from '../../../src/features/passport/book.tsx';
import { StampGrid } from '../../../src/components/stamps/StampGrid.tsx';
import { StampDetailModal } from '../../../src/components/stamps/StampDetailModal.tsx';
import { getCountryEssentials, type CountryEssentials } from '../../../src/services/countryEssentials.ts';
import { brand, corner, voice } from '../../../src/theme/brand.ts'; import { errorCopy } from '../../../src/lib/errorCopy.ts';

// ── Country essentials card ────────────────────────────────────────────────────

function plugHint(plugTypes: string[]): string {
  if (!plugTypes.length) return '';
  return `Type ${plugTypes.join(', ')}. Bring a universal adapter`;
}

function driveLabel(side: string | null): string {
  if (!side) return '';
  return side === 'left' ? 'Drives on the left' : 'Drives on the right';
}

function CountryEssentialsCard({ essentials }: { essentials: CountryEssentials }) {
  const e = essentials;
  const hasEmergency = !!(e.emergency.all || e.emergency.police || e.emergency.ambulance || e.emergency.fire);

  const power = [
    e.voltage != null ? `${e.voltage}V` : null,
    e.frequency != null ? `${e.frequency}Hz` : null,
  ].filter(Boolean).join(' / ');
  const hasPower = e.plugTypes.length > 0 || !!power;
  // A country with emergency numbers alone has no heading over nothing.
  const hasFacts = hasPower || !!e.driveSide;
  const numbers = ([['All', e.emergency.all], ['Police', e.emergency.police], ['Ambulance', e.emergency.ambulance], ['Fire', e.emergency.fire]] as const).filter(([, number]) => number);

  return (
    <View accessibilityLabel="Good to know">
      {hasFacts ? (
        <BookSection title="Good to know">
          {/* Plug / power */}
          {hasPower ? (
            <Fact icon={Zap} title={e.plugTypes.length > 0 ? plugHint(e.plugTypes) : power} sub={e.plugTypes.length > 0 ? power : null} />
          ) : null}
          {/* Drive side */}
          {e.driveSide ? <Fact icon={Car} title={driveLabel(e.driveSide)} /> : null}
        </BookSection>
      ) : null}

      {/* Emergency numbers */}
      {hasEmergency && (
        <View style={es.emergency}>
          <Text accessibilityRole="header" style={es.emergencyTitle}>Emergency numbers</Text>
          <View style={es.numbers}>
            {numbers.map(([who, number]) => (
              <View key={who} style={es.number} accessible accessibilityLabel={`${who}: ${number}`}>
                <Text style={es.numberText}>{number}</Text>
                <Text style={es.who}>{who}</Text>
              </View>
            ))}
          </View>
          {/* ALWAYS render disclaimer for emergency sections — safety requirement */}
          <Text style={es.disclaimer} accessibilityRole="text">
            {e.disclaimer}
          </Text>
        </View>
      )}
    </View>
  );
}

const Fact = ({ icon, title, sub }: { icon: LucideIcon; title: string; sub?: string | null }) => <BookRow icon={icon} title={title} sub={sub} />;

// ── Main screen ────────────────────────────────────────────────────────────────

export default function CountryStampsScreen() {
  const { country: rawCountry } = useLocalSearchParams<{ country: string }>();
  const country = Array.isArray(rawCountry) ? rawCountry[0] : (rawCountry ?? '');

  const [stamps, setStamps] = useState<PassportStampNew[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<PassportStampNew | null>(null);

  const [essentials, setEssentials] = useState<CountryEssentials | null | undefined>(undefined);

  const load = useCallback(async () => {
    if (!country) return;
    setLoading(true);
    setError(null);
    const res = await getMyPassportStamps({ country });
    setLoading(false);
    if (res.ok) {
      setStamps(res.data);
    } else {
      setError(errorCopy(res.message, 'Could not load stamps'));
    }
  }, [country]);

  useEffect(() => { load(); }, [load]);

  // Load country essentials (fail-soft: null = unavailable, skip section)
  useEffect(() => {
    if (!country) return;
    let cancelled = false;
    getCountryEssentials(country).then((result) => {
      if (!cancelled) setEssentials(result);
    }).catch(() => {
      if (!cancelled) setEssentials(null);
    });
    return () => { cancelled = true; };
  }, [country]);

  const handleStampUpdated = useCallback((updated: PassportStampNew) => {
    setStamps((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    setSelected((prev) => (prev?.id === updated.id ? updated : prev));
  }, []);

  // A revoked stamp stays in the collection and is not counted as earned, as on every other page.
  const earned = stamps.filter((st) => !st.isRevoked).length;
  // The last word of the country hangs; a long name keeps the others in the line above.
  const words = country.trim().split(/\s+/);

  return (
    <View style={s.root}>
      <BookPage
        name={country}
        lead={['Stamps from', ...words.slice(0, -1)].join(' ')} accent={words[words.length - 1] || 'here'}
        note={!loading && !error ? `${earned} ${earned === 1 ? 'stamp' : 'stamps'} earned` : null}
        onBack={() => returnToPreviousScreen('/(tabs)/passport')} backLabel="Back"
      >
        {loading && stamps.length === 0 ? (
          <BookWaiting label="Loading stamps" rows={3} tall={0} />
        ) : (
          <StampGrid
            stamps={stamps}
            loading={loading}
            error={error}
            isOwner
            onRetry={load}
            onStampPress={setSelected}
            emptyTitle="No stamps for this country"
            emptySub="Stamps you earn here will appear once you travel to this country."
          />
        )}

        {/* "Good to know" — country essentials block */}
        {essentials != null && <CountryEssentialsCard essentials={essentials} />}
      </BookPage>

      <StampDetailModal
        stamp={selected}
        isOwner
        visible={selected !== null}
        onClose={() => setSelected(null)}
        onStampUpdated={handleStampUpdated}
        username={null}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
});

// ── Essentials card styles ─────────────────────────────────────────────────────

const es = StyleSheet.create({
  /** The numbers one may need in a hurry: on ink, as large as they come. */
  emergency: { marginHorizontal: 16, marginTop: 22, borderRadius: corner.card, backgroundColor: brand.ink, padding: 22, gap: 14 },
  emergencyTitle: { ...voice.card, color: brand.paper },
  numbers: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 28, rowGap: 14 },
  number: { minWidth: 74 },
  numberText: { ...voice.code, fontSize: 44, lineHeight: 47, color: brand.accent, fontVariant: ['tabular-nums'] },
  who: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.paper },
  disclaimer: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: '#D4D4DA' },
});
