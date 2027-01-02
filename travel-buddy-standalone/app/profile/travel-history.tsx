/**
 * Travel History — past trips and distinct visited places (from passport stamps).
 * Read-only screen; shows completed/past-dated trips and a deduplicated place list
 * derived from the user's passport stamps.
 */
import React, { useEffect, useState } from 'react';
import {
  View, Text, ActivityIndicator, StyleSheet, Pressable,
} from 'react-native';
import { router } from 'expo-router';
import { MapPin, Globe, ChevronRight } from 'lucide-react-native';
import { ErrorState } from '../../src/components/ui/ErrorState.tsx';
import { SettingsButton, SettingsDivider, SettingsScreen, SettingsState } from '../../src/components/settings/SettingsUI.tsx';
import { listMyTrips, type TripRow } from '../../src/services/trips';
import { getMyPassportStamps } from '../../src/services/passportStamps';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { space } from '../../src/theme/tokens';
import { formatISODay, toISODate } from '../../src/lib/dateTime/formatters.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────

function isPastTrip(trip: TripRow): boolean {
  if (trip.status === 'completed' || trip.status === 'cancelled') return true;
  // Also include trips whose end date has passed
  if (trip.endDate) {
    return trip.endDate.slice(0, 10) < toISODate(new Date()); // on its last day it still goes on
  }
  return false;
}

function formatDateRange(startDate: string | null, endDate: string | null): string {
  if (!startDate && !endDate) return 'Dates unknown';
  if (startDate && endDate) return `${fmtDate(startDate)} to ${fmtDate(endDate)}`;
  if (startDate) return fmtDate(startDate);
  if (endDate) return fmtDate(endDate);
  return '';
}

function fmtDate(iso: string): string {
  return formatISODay(iso, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

interface VisitedPlace {
  city: string | null;
  country: string | null;
  stampCount: number;
}

// ── Sub-components ───────────────────────────────────────────────────────────

function TripHistoryRow({ trip }: { trip: TripRow }) {
  const dest = trip.destinationCountry
    ? `${trip.destinationCity}, ${trip.destinationCountry}`
    : trip.destinationCity;
  return (
    <Pressable
      style={({ pressed }) => [r.row, pressed && r.rowPressed]}
      onPress={() => router.push(`/trip/${trip.id}` as any)}
      accessibilityRole="button"
      accessibilityLabel={`Open trip ${trip.title}`} accessibilityValue={{ text: [dest, formatDateRange(trip.startDate, trip.endDate)].filter(Boolean).join(', ') }}
    >
      <View style={r.icon}>
        <MapPin size={20} color={brand.ink} strokeWidth={2.2} />
      </View>
      <View style={r.words}>
        <Text style={r.title}>{trip.title}</Text>
        <Text style={r.detail}>{dest}</Text>
        <Text style={r.detail}>{formatDateRange(trip.startDate, trip.endDate)}</Text>
      </View>
      <ChevronRight size={20} color={brand.secondary} strokeWidth={2.2} />
    </Pressable>
  );
}

function PlaceRow({ place }: { place: VisitedPlace }) {
  const label = [place.city, place.country].filter(Boolean).join(', ') || 'Unknown';
  return (
    <View style={r.row}>
      <View style={r.icon}>
        <Globe size={20} color={brand.ink} strokeWidth={2.2} />
      </View>
      <View style={r.words}>
        <Text style={r.title}>{label}</Text>
        <Text style={r.detail}>{place.stampCount} stamp{place.stampCount !== 1 ? 's' : ''}</Text>
      </View>
    </View>
  );
}

/** A heading with its count, and the panel below it: the rows, or why there are none. */
function Group({ title, count, unavailable, empty, onRetry, children }: {
  title: string; count: number; unavailable: string | null; empty: [string, string]; onRetry: () => void; children: React.ReactNode;
}) {
  return (
    <View style={r.group}>
      <View style={r.groupHead}>
        <Text accessibilityRole="header" style={r.groupTitle}>{title}</Text>
        {count > 0 ? <Text style={r.groupCount}>{count}</Text> : null}
      </View>
      <View style={r.panel}>
        {count > 0 ? children : (
          <View style={r.empty}>
            <Text style={r.emptyTitle}>{unavailable ?? empty[0]}</Text>
            <Text style={r.detail}>{unavailable ? 'Check your connection.' : empty[1]}</Text>
            {unavailable ? <SettingsButton small tone="ink" label="Try again" onPress={onRetry} style={r.again} /> : null}
          </View>
        )}
      </View>
    </View>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────────

export default function TravelHistoryScreen() {
  const [loading, setLoading] = useState(true);
  const [pastTrips, setPastTrips] = useState<TripRow[]>([]);
  const [visitedPlaces, setVisitedPlaces] = useState<VisitedPlace[]>([]);
  const [error, setError] = useState<string | null>(null);
  // A failed read is not an empty history: say it could not be read.
  const [tripsUnavailable, setTripsUnavailable] = useState(false);
  const [placesUnavailable, setPlacesUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0); const again = () => setAttempt((n) => n + 1);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(null); setTripsUnavailable(false); setPlacesUnavailable(false);
    (async () => {
      try {
        const [tripsRes, stampsRes] = await Promise.allSettled([
          listMyTrips(),
          getMyPassportStamps(),
        ]);

        if (!alive) return;

        if (tripsRes.status === 'fulfilled') {
          setPastTrips(tripsRes.value.filter(isPastTrip));
        } else {
          setTripsUnavailable(true);
        }
        if (stampsRes.status !== 'fulfilled' || !stampsRes.value.ok) setPlacesUnavailable(true);

        if (stampsRes.status === 'fulfilled' && stampsRes.value.ok) {
          // Deduplicate by city+country, count stamps per place
          const placeMap = new Map<string, VisitedPlace>();
          for (const stamp of stampsRes.value.data) {
            const key = `${stamp.city ?? ''}||${stamp.country ?? ''}`;
            const existing = placeMap.get(key);
            if (existing) {
              existing.stampCount += 1;
            } else {
              placeMap.set(key, {
                city: stamp.city,
                country: stamp.country,
                stampCount: 1,
              });
            }
          }
          // Sort by stamp count descending
          const places = Array.from(placeMap.values()).sort((a, b) => b.stampCount - a.stampCount);
          setVisitedPlaces(places);
        }
      } catch (e) {
        if (alive) setError('Could not load travel history.');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [attempt]);

  return (
    <SettingsScreen title="Travel History">
      {loading ? (
        <View style={r.center}>
          <ActivityIndicator color={brand.ink} size="large" />
        </View>
      ) : error ? (
        <SettingsState><ErrorState message={error} onRetry={again} /></SettingsState>
      ) : (
        <>
          <Group
            title="Past trips"
            count={pastTrips.length}
            unavailable={tripsUnavailable ? 'Your trips could not be loaded.' : null}
            empty={['No completed trips yet.', 'Trips you finish will appear here.']}
            onRetry={again}
          >
            {pastTrips.map((trip, i) => (
              <React.Fragment key={trip.id}>
                {i > 0 ? <SettingsDivider /> : null}
                <TripHistoryRow trip={trip} />
              </React.Fragment>
            ))}
          </Group>

          <Group
            title="Visited places"
            count={visitedPlaces.length}
            unavailable={placesUnavailable ? 'Your stamps could not be loaded.' : null}
            empty={['No stamps collected yet.', 'Places you stamp will appear here.']}
            onRetry={again}
          >
            {visitedPlaces.map((place, i) => (
              <React.Fragment key={`${place.city}||${place.country}`}>
                {i > 0 ? <SettingsDivider /> : null}
                <PlaceRow place={place} />
              </React.Fragment>
            ))}
          </Group>
        </>
      )}
    </SettingsScreen>
  );
}

const r = StyleSheet.create({
  center: { paddingVertical: 80, alignItems: 'center' },
  group: { gap: space.sm },
  groupHead: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  groupTitle: { ...voice.card, flexShrink: 1, color: brand.ink },
  groupCount: { ...voice.card, color: brand.secondary },
  panel: { backgroundColor: brand.soft, borderRadius: corner.tile, overflow: 'hidden' },
  empty: { padding: space.lg, gap: 2 },
  emptyTitle: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  again: { marginTop: space.md },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingVertical: 14, minHeight: 60,
  },
  rowPressed: { opacity: 0.7 },
  icon: { width: 40, height: 40, borderRadius: 13, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, gap: 1 },
  title: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  detail: { fontSize: 14, lineHeight: 19, color: brand.secondary },
});
