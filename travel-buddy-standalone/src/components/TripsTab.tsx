/**
 * TripsTab — Passport "Plans" tab.
 *
 *  - All / Upcoming / Ongoing / Past filter pills
 *  - the ongoing trip, else the next one, as a tall boarding pass
 *  - every other trip as the boarding pass of the Trips page (respects the active filter)
 *  - the years a traveler has been on the road, one line per trip
 *
 * Data, routes, and permissions unchanged: trips come in via props, public
 * views only see public trips, and taps open the existing /trip/[id] screen.
 */
import { useTripWindowClock } from '../hooks/useTripWindowClock.ts';
import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { CachedImage } from './CachedImage.tsx';
import { router } from 'expo-router';
import { ArrowRight, CloudOff, Plane } from 'lucide-react-native';
import type { TripRow } from '../services/trips.ts';
import { avatar } from '../theme/tokens.ts';
import { brand, corner, displayText, voice } from '../theme/brand.ts';
import { cityCode, cityPhotoUri } from '../lib/visuals/cityPhotos.ts';
import { PhotoShade } from './events/PhotoShade.tsx';
import { PassportEmpty } from './passport/PassportEmpty.tsx';
import { PassportPills } from './passport/PassportPills.tsx';
import { TripPass, TripPassSkeleton } from './trips/TripPass.tsx';
import { InkFoot } from './passport/InkFoot.tsx';
import { passCover } from './passport/passCover.ts';
import { CityPhoto } from './ui/CityPhoto.tsx';
import { TicketTear } from './ui/Ticket.tsx';
import { useBottomInset } from '../hooks/useBottomInset.ts';
import { VideoThumbnail } from './ui/VideoThumbnail.tsx';
import { formatISODay } from '../lib/dateTime/formatters.ts';
import { deriveTripDisplayStatus } from '../lib/tripStatus.ts'; import { spokenValue } from '../lib/spokenValue.ts';

type Filter = 'all' | 'upcoming' | 'ongoing' | 'past';

const FILTERS: { key: Filter; label: string; accessibilityLabel: string }[] = [
  { key: 'all', label: 'All', accessibilityLabel: 'All trips' },
  { key: 'upcoming', label: 'Upcoming', accessibilityLabel: 'Upcoming trips' },
  { key: 'ongoing', label: 'Ongoing', accessibilityLabel: 'Ongoing trips' },
  { key: 'past', label: 'Past', accessibilityLabel: 'Past trips' },
];

function bucket(trip: TripRow): Exclude<Filter, 'all'> | 'other' {
  const status = deriveTripDisplayStatus(trip.status, trip.endDate, trip.timezone);
  if (status === 'active') return 'ongoing';
  if (status === 'upcoming' || status === 'planning') return 'upcoming';
  if (status === 'completed') return 'past';
  return 'other';
}

function fmtRange(trip: TripRow): string {
  const opts = { month: 'short', year: 'numeric' } as const;
  try {
    const s = trip.startDate ? formatISODay(trip.startDate, 'en-US', opts) : '';
    const e = trip.endDate ? formatISODay(trip.endDate, 'en-US', opts) : '';
    if (s && e && s !== e) return `${s} to ${e}`;
    return s || e || '';
  } catch {
    return '';
  }
}

const nameOf = (trip: TripRow) => trip.title || [trip.destinationCity, trip.destinationCountry].filter(Boolean).join(', ');
const open = (trip: TripRow) => router.push(`/trip/${trip.id}` as any);

/** The trip that is on now, or the next one: the pass a traveler holds in the hand. */
function FeaturedPass({ trip, ongoing }: { trip: TripRow; ongoing: boolean }) {
  // Without a photograph of the city, one of the way there: a famous coast would stand under the wrong name.
  // Under a cover of its own no second photograph is fetched, unless the cover does not load.
  const [broken, setBroken] = useState<string | null>(null);
  const cover = trip.coverUrl && broken !== trip.coverUrl ? trip.coverUrl : null;
  const scenery = cover ? {} : cityPhotoUri(trip.destinationCity) ? { city: trip.destinationCity } : { scene: 'wing' as const };
  const range = fmtRange(trip);
  const place = [trip.destinationCity, trip.destinationCountry].filter(Boolean).join(', ');
  return (
    <Pressable
      style={({ pressed }) => [tr.featured, pressed && tr.pressed]}
      onPress={() => open(trip)}
      accessibilityRole="button"
      accessibilityLabel={`${ongoing ? 'Ongoing' : 'Upcoming'} trip: ${nameOf(trip)}`} accessibilityValue={spokenValue([place, range].filter(Boolean).join(', '))}
    >
      <CityPhoto {...scenery} width={1000} height={900} shade="none" style={tr.featuredPhoto}>
        {trip.coverMediaType === 'video' && cover ? (
          <VideoThumbnail posterUri={cover} style={[StyleSheet.absoluteFill, tr.square]} />
        ) : cover ? (
          <CachedImage source={{ uri: cover }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setBroken(cover)} />
        ) : null}
        <PhotoShade shade="foot" />
        <InkFoot />
        <View style={[tr.pill, ongoing && tr.pillOn]}>
          <Text style={tr.pillText}>{ongoing ? 'Ongoing' : 'Upcoming'}</Text>
        </View>
        <Text style={tr.featuredTitle} numberOfLines={3}>{nameOf(trip)}</Text>
      </CityPhoto>
      <TicketTear ground={brand.paper} line="#5A5A62" />
      <View style={tr.stub}>
        <View style={tr.where}>
          {trip.destinationCity ? <Text style={tr.code} maxFontSizeMultiplier={1.3} aria-hidden>{cityCode(trip.destinationCity)}</Text> : null}
          {place ? <Text style={tr.small} numberOfLines={2}>{place}</Text> : null}
        </View>
        {range ? <Text style={tr.range}>{range}</Text> : null}
        <View style={tr.go}><ArrowRight size={21} strokeWidth={2.3} color={brand.ink} /></View>
      </View>
    </Pressable>
  );
}

export function TripsTab({
  trips,
  isOwner,
  loading = false,
  error = false,
  onRetry,
}: {
  trips: TripRow[];
  isOwner: boolean;
  loading?: boolean;
  /** The trips read FAILED. Shown as an error with a retry — it used to fall
   *  through to "No trips shown yet", telling the owner they had no trips. */
  error?: boolean;
  onRetry?: () => void;
}) {
  'use no memo'; const visible = isOwner ? trips : trips.filter((t) => t.visibility === 'public');
  const [filter, setFilter] = useState<Filter>('all');
  const bottomInset = useBottomInset();

  const calendarTick = useTripWindowClock(trips);
  // Featured: the ongoing trip, else the soonest upcoming trip.
  const featured = useMemo(() => {
    const ongoing = visible.find((t) => bucket(t) === 'ongoing');
    if (ongoing) return ongoing;
    return visible
      .filter((t) => bucket(t) === 'upcoming' && t.startDate)
      .sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? ''))[0] ?? null;
  }, [visible, calendarTick]);

  const filtered = useMemo(() => {
    const list = filter === 'all' ? visible : visible.filter((t) => bucket(t) === filter);
    // Featured trip is rendered above the list — avoid showing it twice.
    return featured ? list.filter((t) => t.id !== featured.id) : list;
  }, [visible, filter, featured, calendarTick]);

  const timeline = useMemo(() => {
    const byYear = new Map<string, TripRow[]>();
    for (const trip of visible) {
      if (!trip.startDate) continue;
      const year = trip.startDate.slice(0, 4);
      if (!byYear.has(year)) byYear.set(year, []);
      byYear.get(year)!.push(trip);
    }
    return [...byYear.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([year, rows]) => ({
        year,
        rows: rows.sort((a, b) => (b.startDate ?? '').localeCompare(a.startDate ?? '')),
      }));
  }, [visible]);

  if (loading && visible.length === 0) {
    return (
      <View style={[tr.list, { paddingBottom: bottomInset }]} accessible accessibilityLabel="Loading trips" accessibilityState={{ busy: true }}>
        <TripPassSkeleton tall />
      </View>
    );
  }

  if (error && visible.length === 0) {
    return (
      <View style={{ paddingBottom: bottomInset }} testID="trips-tab-error">
        <PassportEmpty icon={CloudOff} title="Couldn't load your trips" body="Check your connection and try again."
          action={onRetry ? { label: 'Try again', onPress: onRetry } : undefined} />
      </View>
    );
  }

  if (visible.length === 0) {
    return (
      <View style={{ paddingBottom: bottomInset }}>
        <PassportEmpty icon={Plane} scene="wing" title="No trips shown yet"
          body={isOwner ? 'Create your first trip to see it here.' : 'No public trips to show.'}
          action={isOwner ? { label: 'Plan a trip', onPress: () => router.push('/trip/new' as any) } : undefined} />
      </View>
    );
  }

  const featuredBucket = featured ? bucket(featured) : null;
  const showFeatured = featured && (filter === 'all' || featuredBucket === filter);

  return (
    <View style={{ paddingBottom: bottomInset }}>
      <PassportPills options={FILTERS} selected={filter} onSelect={setFilter} />

      {/* featured current / upcoming trip */}
      {showFeatured ? (
        <View style={tr.first}>
          <Text style={tr.heading} accessibilityRole="header">
            {featuredBucket === 'ongoing' ? 'Ongoing Trip' : 'Upcoming Trip'}
          </Text>
          <FeaturedPass trip={featured!} ongoing={featuredBucket === 'ongoing'} />
        </View>
      ) : null}

      {/* trip cards (respect filter) */}
      {filtered.length > 0 ? (
        <View style={tr.list}>
          {filtered.map((trip) => (
            <TripPass key={trip.id} id={trip.id} title={nameOf(trip)} destinationCity={trip.destinationCity} destinationCountry={trip.destinationCountry}
              startDate={trip.startDate} endDate={trip.endDate} timezone={trip.timezone} status={trip.status}
              coverUrl={passCover(trip)} onPress={() => open(trip)} />
          ))}
        </View>
      ) : !showFeatured ? (
        <View style={tr.filterEmpty}>
          <Text style={tr.filterEmptyText}>No {filter} trips.</Text>
        </View>
      ) : null}

      {/* timeline for travelers with history */}
      {filter === 'all' && timeline.length > 1 ? (
        <View style={tr.timeline}>
          <Text style={tr.heading} accessibilityRole="header">Trip Timeline</Text>
          {timeline.map(({ year, rows }) => (
            <View key={year} style={tr.timelineYear}>
              <Text style={tr.yearLabel} maxFontSizeMultiplier={1.3}>{year}</Text>
              <View style={tr.route} />
              {rows.map((trip) => (
                <Pressable
                  key={trip.id}
                  style={({ pressed }) => [tr.timelineRow, pressed && tr.pressed]}
                  onPress={() => open(trip)}
                  accessibilityRole="button"
                  accessibilityLabel={`Trip: ${nameOf(trip)}`} accessibilityValue={spokenValue(fmtRange(trip))}
                >
                  <View style={tr.stop} />
                  <Text style={tr.timelineText} numberOfLines={2}>{nameOf(trip)}</Text>
                  {fmtRange(trip) ? <Text style={tr.timelineDate}>{fmtRange(trip)}</Text> : null}
                </Pressable>
              ))}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const ROUTE_STOP = 16;

const tr = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  first: { gap: 14, marginTop: 24 },
  heading: { ...voice.section, color: brand.ink, marginHorizontal: 20 },

  featured: { marginHorizontal: 16, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  featuredPhoto: { minHeight: 290, justifyContent: 'flex-end', paddingHorizontal: 20, paddingTop: 66, paddingBottom: 8 },
  square: { borderRadius: 0 },
  featuredTitle: { ...displayText(35), color: brand.paper },
  pill: { position: 'absolute', top: 14, left: 14, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: brand.paper },
  pillOn: { backgroundColor: brand.orange },
  pillText: { ...voice.print, fontSize: 14, lineHeight: 18, fontWeight: '700', color: brand.ink },
  stub: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 10, paddingLeft: 20, paddingRight: 16, paddingBottom: 18, marginTop: -2 },
  where: { flexGrow: 1.2, flexShrink: 1, flexBasis: 104 },
  code: { ...voice.code, color: brand.paper },
  small: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.15, color: brand.onInk },
  range: { ...voice.button, color: brand.paper, flexGrow: 1, flexShrink: 1, flexBasis: 90 },
  go: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },

  list: { paddingHorizontal: 16, marginTop: 16, gap: 14 },

  filterEmpty: { marginHorizontal: 16, marginTop: 20, padding: 24, borderRadius: corner.tile, backgroundColor: brand.tint },
  filterEmptyText: { ...voice.card, color: brand.ink },

  // One line down each year, with a stop for every trip
  timeline: { marginTop: 40, gap: 22 },
  timelineYear: { marginHorizontal: 20 },
  yearLabel: { ...displayText(46), color: brand.ink, marginBottom: 4 },
  route: { position: 'absolute', left: 6.5, top: 72, bottom: 26, width: 3, borderRadius: 2, backgroundColor: brand.orange },
  timelineRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, minHeight: 52, paddingLeft: 34, paddingVertical: 6 },
  stop: { position: 'absolute', left: 0, top: 19, width: ROUTE_STOP, height: ROUTE_STOP, borderRadius: ROUTE_STOP / 2, borderWidth: 3, borderColor: brand.orange, backgroundColor: brand.paper },
  timelineText: { ...voice.button, fontSize: 18, lineHeight: 23, color: brand.ink, flexGrow: 1, flexShrink: 1, flexBasis: 130 },
  timelineDate: { fontSize: 14.5, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },
});
