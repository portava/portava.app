/**
 * Trip recap — /trip/:id/recap (HM-F15).
 *
 * `GET /trips/:tripId/memories/recap`, §18 TripMemoryProjection. The server
 * decides everything: accepted crew only, the trip owner's Memories that THIS
 * crew member may read (§23 canReadMemory "trip"), participants disclosed per
 * §10 and counted here, never named. Rows arrive in trip order.
 *
 * Three answers kept apart: not on this trip (not_found — nothing to retry),
 * could not build it (an error and a retry), and a trip with no memories yet.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { firstParam } from '../../../src/lib/routeParams.ts';
import { FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions, type ViewProps } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight } from 'lucide-react-native';
import { TripBack, TripNotice } from '../../../src/components/trip/TripStates.tsx';
import { CityPhoto } from '../../../src/components/ui/CityPhoto.tsx';
import { PageClock } from '../../../src/components/ui/DarkPage.tsx'; import { useHeroClock } from '../../../src/components/trips/PageHero.tsx';
import { ShimmerBox } from '../../../src/components/ui/ShimmerBox.tsx';
import { TiltHeading } from '../../../src/components/ui/TiltHeading.tsx';
import { brand, corner, displayText, displayWidth } from '../../../src/theme/brand.ts';
import { MemoryCollection } from '../../../src/features/memories/social/MemoryCollection.tsx';
import type { MemoryDetailAccess } from '../../../src/services/memoryOwnerRequest.ts';
import { getTripMemoryRecap, type TripRecapRow } from '../../../src/services/memorySocial.ts'; import { errorCopy } from '../../../src/lib/errorCopy.ts';

type State =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; rows: TripRecapRow[] };

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export default function TripRecapRoute() {
  const params = useLocalSearchParams<{ id: string }>();
  const tripId = firstParam(params.id) ?? '';
  return <MemoryCollection page key={tripId}>{access => <TripRecap tripId={tripId} access={access} />}</MemoryCollection>;
}

function TripRecap({ tripId, access }: { tripId:string; access:MemoryDetailAccess }) {
  const insets = useSafeAreaInsets();
  const generation = React.useRef(0);
  const [state, setState] = useState<State>({ kind: 'loading' }), clock = useHeroClock(undefined, insets.top);

  const load = useCallback(async () => {
    if (!tripId) { setState({ kind: 'unavailable' }); return; }
    if (!access.isCurrent()) return;
    const request = ++generation.current;
    setState({ kind: 'loading' });
    const res = await getTripMemoryRecap(tripId, access);
    if (!access.isCurrent() || request !== generation.current) return;
    if (res.ok) setState({ kind: 'ready', rows: res.rows });
    else if (res.kind === 'not_found') setState({ kind: 'unavailable' });
    else setState({ kind: 'error', message: errorCopy(res.message, 'The recap of this trip could not be loaded.') });
  }, [tripId, access]);

  useEffect(() => { void load(); }, [load]);

  const goBack = () => returnToPreviousScreen(tripId ? `/trip/${tripId}` : '/(tabs)/trips');
  const back = { onBack: goBack, backLabel: 'Go back' };

  if (state.kind === 'unavailable') {
    return (
      <View style={s.screen} testID="trip-recap-unavailable">
        <TripNotice {...back} scene="road" lead="No recap for you on" accent="this trip"
          text="A trip recap is shared with the people who were on the trip." />
      </View>
    );
  }
  if (state.kind === 'error') {
    return (
      <TripNotice {...back} scene="road" lead="The recap did" accent="not load" text={state.message}
        action={{ label: 'Try again', onPress: () => { void load(); }, testID: 'trip-recap-retry' }} />
    );
  }
  if (state.kind === 'ready' && state.rows.length === 0) {
    return (
      <View style={s.screen} testID="trip-recap-empty">
        <TripNotice {...back} scene="friends" lead="No memories from this trip" accent="yet"
          text="Memories from this trip that you can see will appear here, in order." />
      </View>
    );
  }

  const rows = state.kind === 'ready' ? state.rows : null;
  return (
    <View style={s.screen}>
      <PageClock past={clock.past} />
      <FlatList onScroll={clock.onScroll} scrollEventThrottle={32}
        data={rows ?? []}
        keyExtractor={(r) => r.memory_id}
        ListHeaderComponent={<RecapFront rows={rows} onBack={goBack} onPhoto={clock.onHeroLayout} />}
        contentContainerStyle={[s.list, { paddingBottom: insets.bottom + 40 }]}
        renderItem={({ item, index }) => {
          const people = item.people?.length ?? 0;
          const items = item.media_count ?? 0; // every photo AND video; the projection sends no kinds, so the word is "item"
          const place = [item.location_city, item.location_country].filter(Boolean).join(', ');
          const meta = [when(item.occurred_at), items ? `${items} item${items === 1 ? '' : 's'}` : null, people ? `with ${people} ${people === 1 ? 'person' : 'people'}` : null].filter(Boolean).join(' · ');
          return (
            <Pressable style={({ pressed }) => [s.row, index > 0 && s.rule, pressed && s.pressed]} onPress={() => { if (access.isCurrent()) router.push(`/memory/${item.memory_id}` as never); }} accessibilityRole="button" testID={`trip-recap-row-${item.memory_id}`}>
              <Text style={s.number} aria-hidden maxFontSizeMultiplier={1.3}>{index + 1}</Text>
              <View style={s.words}>
                <Text style={s.name} numberOfLines={3}>{item.title || 'Untitled memory'}</Text>
                {place ? <Text style={s.place} numberOfLines={2}>{place}</Text> : null}
                {meta ? <Text style={s.meta}>{meta}</Text> : null}
              </View>
              <ChevronRight size={22} strokeWidth={2.2} color={brand.secondary} />
            </Pressable>
          );
        }}
      />
    </View>
  );
}

/** The photograph of where the first memory happened, and how many memories the trip left. */
function RecapFront({ rows, onBack, onPhoto }: { rows: TripRecapRow[] | null; onBack: () => void; onPhoto: ViewProps['onLayout'] }) {
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const size = Math.round(Math.min(96, (Math.min(width, 720) - 48) / displayWidth('recap')) / Math.max(1, Math.min(fontScale, 1.35)));
  const cities = [...new Set((rows ?? []).map((row) => row.location_city).filter(Boolean))] as string[];
  return (
    <View>
      <View onLayout={onPhoto}><CityPhoto city={cities[0]} scene={cities[0] ? undefined : 'friends'} shade="hero" width={1000} height={1100}
        style={[s.photo, { minHeight: Math.max(380, Math.min(540, height * 0.56)), paddingTop: insets.top + 8 }]}>
        <TripBack onPress={onBack} label="Go back" />
        <View>
          <TiltHeading lead="Trip" accent="recap" size={size} color={brand.paper} />
          {rows ? (
            <Text style={s.count}>
              {[`${rows.length} ${rows.length === 1 ? 'memory' : 'memories'}`, cities.length > 0 && cities.length < 4 ? `from ${cities.length > 1 ? `${cities.slice(0, -1).join(', ')} and ${cities.at(-1)}` : cities[0]}` : null].filter(Boolean).join(' ')}
            </Text>
          ) : null}
        </View>
      </CityPhoto></View>
      {rows ? <View style={s.gap} /> : (
        <View style={s.waiting} accessible accessibilityRole="progressbar" accessibilityLabel="Loading the recap">
          {[0, 1, 2].map((i) => (
            <View key={i} style={s.waitingRow}><ShimmerBox height={44} width={34} /><View style={s.waitingWords}><ShimmerBox height={20} width="70%" /><ShimmerBox height={15} width="45%" /></View></View>
          ))}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brand.paper },
  list: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  photo: { justifyContent: 'space-between', gap: 60, paddingHorizontal: 20, paddingBottom: 30, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  count: { fontSize: 19, lineHeight: 26, fontWeight: '700', letterSpacing: -0.35, color: brand.paper, marginTop: 14 },
  gap: { height: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 96, marginHorizontal: 20, paddingVertical: 20 },
  rule: { borderTopWidth: 1, borderTopColor: brand.line },
  number: { ...displayText(44), minWidth: 46, color: brand.ink, alignSelf: 'flex-start' },
  words: { flex: 1, gap: 3 },
  name: { fontSize: 22, lineHeight: 26, fontWeight: '800', letterSpacing: -0.7, color: brand.ink },
  place: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  meta: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  pressed: { opacity: 0.85, transform: [{ scale: 0.985 }] },
  waiting: { paddingHorizontal: 20, paddingTop: 32, gap: 30 },
  waitingRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  waitingWords: { flex: 1, gap: 9 },
});
