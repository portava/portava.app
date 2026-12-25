/**
 * Travel History — past trips and distinct visited places (from passport stamps).
 * Read-only screen; shows completed/past-dated trips and a deduplicated place list
 * derived from the user's passport stamps.
 */
import React, { useEffect, useState } from 'react';
import {
  View, Text, ScrollView, ActivityIndicator, StyleSheet, Pressable,
} from 'react-native';
import { router } from 'expo-router';
import { MapPin, CalendarDays, Globe } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TryAgain } from '../../src/components/ui/TryAgain.tsx';
import { ChevronRight, ArrowLeft } from '../../src/components/icons/directional';
import { listMyTrips, type TripRow } from '../../src/services/trips';
import { getMyPassportStamps } from '../../src/services/passportStamps';
import { PP, PP_LABEL } from '../../src/theme/passportTokens';
import { space, color, avatar } from '../../src/theme/tokens';
import { formatISODay, toISODate } from '../../src/lib/dateTime/formatters.ts'; import { placeWithCountry, tr } from '../../src/i18n/index.ts'; import { fromTo } from '../../src/lib/inLine.ts';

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
  if (!startDate && !endDate) return tr('stories.datesUnknown');
  if (startDate && endDate) return fromTo(fmtDate(startDate), fmtDate(endDate));
  if (startDate) return fmtDate(startDate);
  if (endDate) return fmtDate(endDate);
  return '';
}

function fmtDate(iso: string): string {
  return formatISODay(iso, { month: 'short', day: 'numeric', year: 'numeric' });
}

interface VisitedPlace {
  city: string | null;
  country: string | null;
  stampCount: number;
}

// ── Sub-components ───────────────────────────────────────────────────────────

function TripHistoryRow({ trip }: { trip: TripRow }) {
  const dest = trip.destinationCountry
    ? placeWithCountry(trip.destinationCity, trip.destinationCountry)
    : trip.destinationCity;
  return (
    <Pressable
      style={r.tripRow}
      onPress={() => router.push(`/trip/${trip.id}` as any)}
      accessibilityRole="button"
      accessibilityLabel={tr('stories.openTrip', { title: trip.title })}
    >
      <View style={r.tripIcon}>
        <MapPin size={16} color={PP.inkMuted} />
      </View>
      <View style={r.tripBody}>
        <Text style={r.tripTitle} numberOfLines={1}>{trip.title}</Text>
        <Text style={r.tripDest} numberOfLines={1}>{dest}</Text>
        <View style={r.tripMeta}>
          <CalendarDays size={11} color={PP.inkMuted} />
          <Text style={r.tripMetaText}>{formatDateRange(trip.startDate, trip.endDate)}</Text>
        </View>
      </View>
      <ChevronRight size={16} color={PP.inkMuted} />
    </Pressable>
  );
}

function PlaceRow({ place }: { place: VisitedPlace }) {
  const label = placeWithCountry(place.city, place.country) || tr('common.unknown');
  return (
    <View style={r.placeRow}>
      <View style={r.placeIcon}>
        <Globe size={14} color={PP.inkMuted} />
      </View>
      <Text style={r.placeLabel} numberOfLines={1}>{label}</Text>
      <Text style={r.placeCount}>{tr('stories.stamps', { count: place.stampCount })}</Text>
    </View>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────────

export default function TravelHistoryScreen() {
  const insets = useSafeAreaInsets();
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
        if (alive) setError(tr('stories.couldNotLoadTravelHistory'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [attempt]);

  return (
    <View style={[r.root, { backgroundColor: PP.paper }]}>
      {/* Header */}
      <View style={[r.header, { paddingTop: Math.max(insets.top + space.sm, 54) }]}>
        <Pressable
          style={r.backBtn}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/passport' as any))}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={tr('common.goBack')}
        >
          <ArrowLeft size={22} color={PP.ink} />
        </Pressable>
        <Text style={r.headerTitle}>{tr('stories.travelHistory')}</Text>
        <View style={r.headerRight} />
      </View>

      {loading ? (
        <View style={r.center}>
          <ActivityIndicator color={PP.ink} size="large" />
        </View>
      ) : error ? (
        <View style={r.center}>
          <Text style={r.errorText}>{error}</Text>
          <TryAgain onPress={again} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={r.content}>
          {/* Past Trips */}
          <View style={r.section}>
            <View style={r.sectionHeader}>
              <Text style={r.sectionTitle}>{tr('stories.pastTrips')}</Text>
              {pastTrips.length > 0 && (
                <Text style={r.sectionCount}>{pastTrips.length}</Text>
              )}
            </View>
            {pastTrips.length === 0 ? (
              <View style={r.emptyCard}>
                <Text style={r.emptyText}>{tripsUnavailable ? tr('stories.yourTripsCouldNotLoaded') : tr('stories.noCompletedTripsYet')}</Text>
                <Text style={r.emptyHint}>{tripsUnavailable ? tr('common.checkYourConnection') : tr('stories.tripsFinishWillAppearHere')}</Text>
                {tripsUnavailable ? <TryAgain onPress={again} /> : null}
              </View>
            ) : (
              <View style={r.card}>
                {pastTrips.map((trip, i) => (
                  <View key={trip.id}>
                    <TripHistoryRow trip={trip} />
                    {i < pastTrips.length - 1 && <View style={r.divider} />}
                  </View>
                ))}
              </View>
            )}
          </View>

          {/* Visited Places */}
          <View style={r.section}>
            <View style={r.sectionHeader}>
              <Text style={r.sectionTitle}>{tr('stories.visitedPlaces')}</Text>
              {visitedPlaces.length > 0 && (
                <Text style={r.sectionCount}>{visitedPlaces.length}</Text>
              )}
            </View>
            {visitedPlaces.length === 0 ? (
              <View style={r.emptyCard}>
                <Text style={r.emptyText}>{placesUnavailable ? tr('stories.yourStampsCouldNotLoaded') : tr('stories.noStampsCollectedYet')}</Text>
                <Text style={r.emptyHint}>{placesUnavailable ? tr('common.checkYourConnection') : tr('stories.placesStampWillAppearHere')}</Text>
                {placesUnavailable ? <TryAgain onPress={again} /> : null}
              </View>
            ) : (
              <View style={r.card}>
                {visitedPlaces.map((place, i) => (
                  <View key={`${place.city}||${place.country}`}>
                    <PlaceRow place={place} />
                    {i < visitedPlaces.length - 1 && <View style={r.divider} />}
                  </View>
                ))}
              </View>
            )}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

const r = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.lg, paddingBottom: space.md,
    borderBottomWidth: 1, borderBottomColor: PP.borderLight,
    backgroundColor: PP.paper,
  },
  backBtn: { padding: 4 },
  headerTitle: {
    flex: 1, textAlign: 'center',
    fontFamily: 'Courier', fontWeight: '700',
    fontSize: 17, color: PP.ink, letterSpacing: 0.5,
  },
  headerRight: { width: 30 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  errorText: { fontSize: 15, color: PP.seal, textAlign: 'center', padding: space.xl },
  content: { padding: space.lg, gap: space.xl, paddingBottom: 60 },
  section: { gap: space.sm },
  sectionHeader: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
  },
  sectionTitle: {
    ...PP_LABEL, fontSize: 10, color: PP.ink, letterSpacing: 2,
  },
  sectionCount: {
    fontFamily: 'Courier', fontSize: 10, fontWeight: '700',
    color: PP.inkMuted, backgroundColor: PP.borderLight,
    paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8,
  },
  card: {
    backgroundColor: PP.paper,
    borderRadius: 12, borderWidth: 1, borderColor: PP.borderLight,
    overflow: 'hidden',
  },
  emptyCard: {
    backgroundColor: PP.paper,
    borderRadius: 12, borderWidth: 1, borderColor: PP.borderLight,
    padding: space.xl, alignItems: 'center', gap: space.xs,
  },
  emptyText: { fontFamily: 'Courier', fontSize: 14, color: PP.inkMuted, fontWeight: '600' },
  emptyHint: { fontSize: 13, color: PP.inkMuted, textAlign: 'center' },
  divider: { height: 1, backgroundColor: PP.borderLight, marginStart: 48 },
  tripRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.md, paddingVertical: space.md, gap: space.sm, minHeight: 64,
  },
  tripIcon: {
    width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2,
    backgroundColor: PP.borderLight, alignItems: 'center', justifyContent: 'center',
  },
  tripBody: { flex: 1, gap: 2 },
  tripTitle: { fontFamily: 'Courier', fontSize: 14, fontWeight: '700', color: PP.ink },
  tripDest: { fontSize: 13, color: PP.inkMuted },
  tripMeta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  tripMetaText: { fontSize: 11, color: PP.inkMuted },
  placeRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.md, paddingVertical: 12, gap: space.sm, minHeight: 44,
  },
  placeIcon: {
    width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2,
    backgroundColor: PP.borderLight, alignItems: 'center', justifyContent: 'center',
  },
  placeLabel: { flex: 1, fontFamily: 'Courier', fontSize: 13, color: PP.ink },
  placeCount: { fontSize: 12, color: PP.inkMuted, fontWeight: '600' },
});
