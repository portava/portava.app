/**
 * Destination detail screen — shows all passport content (Memories, Stamps,
 * Postcards, Trips) for a single city, grouped into labelled sections.
 *
 * Route param `city` is the URL-encoded destination key produced by
 * `encodeDestinationKey(group.key)` in the DestinationsTab.
 */
import React, { useCallback, useMemo, useState, useEffect } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { CachedImage } from '../../src/components/CachedImage';
import { useLocalSearchParams, router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Compass, MapPin, WifiOff } from 'lucide-react-native';
import { usePassport } from '../../src/hooks/usePassport.ts';
import { listMyTrips, type TripRow } from '../../src/services/trips.ts';
import {
  groupByDestination,
  decodeDestinationKey,
  type DestinationGroup,
} from '../../src/utils/destinationGrouping.ts';
import { StampBadge } from '../../src/components/PassportStamps.tsx';
import { MemoryCover } from '../../src/components/ui/MemoryCover.tsx'; import { VideoThumbnail } from '../../src/components/ui/VideoThumbnail.tsx'; import { postcardStill } from '../../src/lib/media/videoPosterRef.ts';
import { formatISODay } from '../../src/lib/dateTime/formatters.ts'; import { brand, corner, displayText, TILT, voice } from '../../src/theme/brand.ts';
import { PhotoShade } from '../../src/components/events/PhotoShade.tsx'; import { PageProblem } from '../../src/components/place/PageProblem.tsx';
import { EDGE, PhotoPage, PhotoPageLoading, PillButton, Section, Words } from '../../src/components/place/PhotoPage.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';

const monthOf = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

// ── Memory: its photograph with the title on it ───────────────────────────────

function MemoryTile({ memory, alone }: { memory: import('../../src/services/passportStamps.ts').PassportMemory; alone: boolean }) {
  return (
    <View style={[s.memory, alone && s.memoryAlone]}>
      {memory.photoUrl ? (
        <>
          <MemoryCover uri={memory.photoUrl} mediaType={memory.mediaType} style={StyleSheet.absoluteFill}><CachedImage source={{ uri: memory.photoUrl }} thumbnailWidth={900} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" /></MemoryCover>
          <PhotoShade shade="foot" />
        </>
      ) : null}
      <Text style={s.memoryTitle} numberOfLines={3}>{memory.title ?? 'Untitled memory'}</Text>
      {memory.description ? <Text style={s.memoryWords} numberOfLines={2}>{memory.description}</Text> : null}
      <Text style={s.memoryWords}>{monthOf(memory.earnedAt)}</Text>
    </View>
  );
}

// ── Postcard: the picture, and what was written beside it ─────────────────────

function PostcardRow({ postcard }: { postcard: import('../../src/types/models.ts').PassportPostcard }) {
  const still = postcardStill(postcard);
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [s.row, pressed && s.pressed]} onPress={() => router.push(`/post/${postcard.postId}` as any)}>
      {still.isVideo ? <VideoThumbnail posterUri={still.uri} accessibilityLabel="Video" style={s.postcardPhoto} /> : postcard.mediaUrl ? (
        <CachedImage source={{ uri: postcard.mediaUrl }} thumbnailWidth={400} style={s.postcardPhoto} resizeMode="cover" fallbackLabel="" />
      ) : null}
      <View style={s.words}>
        {postcard.caption ? <Text style={s.rowTitle} numberOfLines={3}>{postcard.caption}</Text> : null}
        <Text style={s.rowMeta} numberOfLines={2}>{[postcard.locationName, monthOf(postcard.createdAt)].filter(Boolean).join(', ')}</Text>
      </View>
    </Pressable>
  );
}

// ── Trip: a wide card with its cover ──────────────────────────────────────────

function TripCard({ trip }: { trip: import('../../src/services/trips.ts').TripRow }) {
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [s.trip, pressed && s.pressed]} onPress={() => router.push(`/trip/${trip.id}` as any)}>
      {trip.coverUrl ? <><CachedImage source={{ uri: trip.coverUrl }} thumbnailWidth={1000} style={StyleSheet.absoluteFill} resizeMode="cover" fallbackLabel="" /><PhotoShade shade="foot" /></> : null}
      <Text style={s.tripTitle} numberOfLines={2}>{trip.title}</Text>
      <Text style={s.memoryWords}>
        {[trip.startDate
          ? formatISODay(trip.startDate, 'en-US', { month: 'short', year: 'numeric' })
          : null,
          trip.status,
        ].filter(Boolean).join(' · ')}
      </Text>
    </Pressable>
  );
}

// ── Empty section placeholder ─────────────────────────────────────────────────

type SectionState = 'read' | 'loading' | 'unread';

function EmptySection({ label, state, onRetry }: { label: string; state: SectionState; onRetry: () => void }) {
  if (state === 'loading') {
    return <View accessible accessibilityRole="progressbar" accessibilityLabel={`Loading ${label.toLowerCase()}`}><ShimmerBox width="100%" height={96} borderRadius={corner.ticket} /></View>;
  }
  return (
    <View style={s.emptySection}>
      <Words quiet>{state === 'unread' ? `Your ${label.toLowerCase()} could not be loaded.` : `No ${label.toLowerCase()} for this destination.`}</Words>
      {state === 'unread' ? <PillButton label="Try again" onPress={onRetry} /> : null}
    </View>
  );
}

/** A number only for a section that was read: "(0)" beside one that was not looked like a fact. */
const heading = (label: string, count: number, state: SectionState) =>
  (count === 0 && state !== 'read' ? label : `${label} (${count})`);

// ── DestinationDetailScreen ───────────────────────────────────────────────────

export default function DestinationDetailScreen() {
  const { city: cityParam } = useLocalSearchParams<{ city: string }>();
  const {
    memories, stamps, postcards, loading, sectionLoading, memoriesUnreadable, postcardsUnreadable, stampsError, reload,
  } = usePassport();
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [tripsLoaded, setTripsLoaded] = useState(false);
  const [tripsUnreadable, setTripsUnreadable] = useState(false);
  const stampsUnreadable = stampsError === 'initial';

  const loadTrips = useCallback(() => {
    setTripsLoaded(false);
    listMyTrips()
      .then((rows) => { setTrips(rows); setTripsUnreadable(false); })
      .catch(() => { setTripsUnreadable(true); })
      .finally(() => { setTripsLoaded(true); });
  }, []);
  useEffect(() => { loadTrips(); }, [loadTrips]);

  // Decode the key passed from DestinationsTab
  const targetKey = useMemo(
    () => (cityParam ? decodeDestinationKey(cityParam) : ''),
    [cityParam],
  );

  // Re-group and find the matching destination
  const group: DestinationGroup | null = useMemo(() => {
    const groups = groupByDestination(memories, stamps, postcards, trips);
    return groups.find((g) => g.key === targetKey) ?? null;
  }, [memories, stamps, postcards, trips, targetKey]);

  const retry = () => { reload(); loadTrips(); };
  const stateOf = (pending: boolean, unread: boolean): SectionState => (pending ? 'loading' : unread ? 'unread' : 'read');
  const states = {
    memories: stateOf(sectionLoading.memories, memoriesUnreadable),
    stamps: stateOf(sectionLoading.stamps, stampsUnreadable),
    postcards: stateOf(sectionLoading.postcards, postcardsUnreadable),
    trips: stateOf(false, tripsUnreadable),
  };

  const back = () => returnToPreviousScreen('/(tabs)/passport');

  // The profile paints first; "not found" has to wait for the sections as well.
  const sectionsPending = sectionLoading.memories || sectionLoading.stamps || sectionLoading.postcards;
  if (loading || !tripsLoaded || (!group && sectionsPending)) return <PhotoPageLoading name={group?.city ?? 'Destination'} onBack={back} share={0.5} />;
  if (!group && (memoriesUnreadable || stampsUnreadable || postcardsUnreadable || tripsUnreadable)) {
    return <PageProblem name="Destination" icon={WifiOff} words="This destination could not be loaded." onRetry={retry} onBack={back} />;
  }
  if (!group) return <PageProblem name="Destination" icon={Compass} words="Destination not found." onBack={back} />;

  return (
    <PhotoPage
      name={group.city} photo={group.heroImageUrl} city={[group.city, group.country].filter(Boolean).join(', ')} mark={MapPin} share={0.56} most={3}
      below={group.country ? <Text style={s.country}>{group.country}</Text> : null} onBack={back}
      scroll={{ showsVerticalScrollIndicator: false }}
    >
      {/* Memories */}
      <Section title={heading('Memories', group.memories.length, states.memories)} flush={group.memories.length > 1}>
        {group.memories.length === 0 ? (
          <EmptySection label="Memories" state={states.memories} onRetry={retry} />
        ) : group.memories.length === 1 ? <MemoryTile memory={group.memories[0]} alone /> : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
            {group.memories.map((m) => <MemoryTile key={m.id} memory={m} alone={false} />)}
          </ScrollView>
        )}
      </Section>

      {/* Stamps */}
      <Section title={heading('Stamps', group.stamps.length, states.stamps)}>
        {group.stamps.length === 0 ? (
          <EmptySection label="Stamps" state={states.stamps} onRetry={retry} />
        ) : (
          <View style={s.stamps}>
            {group.stamps.map((stamp) => (
              <StampBadge
                key={stamp.id}
                stamp={stamp}
                onPress={stamp.locked ? undefined : () => router.push({ pathname: '/stamp/[stampId]', params: { stampId: stamp.id } })}
                size={100}
                rotate={TILT}
              />
            ))}
          </View>
        )}
      </Section>

      {/* Postcards */}
      <Section title={heading('Postcards', group.postcards.length, states.postcards)}>
        {group.postcards.length === 0 ? (
          <EmptySection label="Postcards" state={states.postcards} onRetry={retry} />
        ) : <View style={s.list}>{group.postcards.map((p) => <PostcardRow key={p.id} postcard={p} />)}</View>}
      </Section>

      {/* Trips */}
      <Section title={heading('Trips', group.trips.length, states.trips)}>
        {group.trips.length === 0 ? (
          <EmptySection label="Trips" state={states.trips} onRetry={retry} />
        ) : <View style={s.trips}>{group.trips.map((trip) => <TripCard key={trip.id} trip={trip} />)}</View>}
      </Section>
    </PhotoPage>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.98 }] },
  country: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.paper },
  words: { flex: 1, minWidth: 0, gap: 4 },
  rail: { gap: 12, paddingHorizontal: EDGE },
  memory: { width: 246, minHeight: 310, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'flex-end', gap: 5, padding: 20, backgroundColor: brand.ink },
  memoryAlone: { width: '100%', minHeight: 330 },
  memoryTitle: { ...displayText(27), color: brand.paper },
  memoryWords: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.paper },
  stamps: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, paddingVertical: 6 },
  list: { gap: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  postcardPhoto: { width: 132, height: 98, borderRadius: 18, overflow: 'hidden', backgroundColor: brand.soft },
  rowTitle: { ...voice.card, fontSize: 19, lineHeight: 24, color: brand.ink },
  rowMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  trips: { gap: 12 },
  trip: { minHeight: 150, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'flex-end', gap: 4, padding: 20, backgroundColor: brand.ink },
  tripTitle: { ...displayText(28), color: brand.paper },
  emptySection: { alignItems: 'flex-start', gap: 12 },
});
