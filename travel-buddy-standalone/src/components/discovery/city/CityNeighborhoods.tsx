import React, { memo, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import { Minus, Plus, Search } from 'lucide-react-native';
import type { DiscoveryPlace } from '../../../services/discovery.ts';
import { listPartialEmptyTitle, listPartialNotice } from '../../../services/discoveryCoverageNotice.ts';
import { fromPlace, isHiddenCard, useHiddenChoices } from '../../../services/hiddenChoices.ts';
import { brand, displayText, displayWidth, voice } from '../../../theme/brand.ts';
import { neighborhoodsOf } from './cityPlaces.ts';
import { PlaceLine } from './PlaceLine.tsx';
import { ShelfMissing, ShelfTitle } from './CityShelf.tsx';

const FIRST = 5, LINES = 4;

interface CityNeighborhoodsProps {
  city: string;
  /** Every place of this city that is loaded. */
  places: readonly DiscoveryPlace[];
  /** The ids that the list of this page draws too, and reports there. */
  listed: ReadonlySet<string>;
  onOpen: (place: DiscoveryPlace) => void;
  /** A list that these places come from did not come whole. */
  partial?: boolean;
  /** More of them are on their way. */
  waiting?: boolean;
  onRetry?: () => void;
}

/**
 * The parts of the city in large type, from what is loaded: a name stands here once two places carry it. A tap opens
 * those places in the row itself, and the search goes on from there.
 */
export const CityNeighborhoods = memo(function CityNeighborhoods({ city, places, listed, onOpen, partial = false, waiting = false, onRetry }: CityNeighborhoodsProps) {
  const hidden = useHiddenChoices();
  const areas = useMemo(() => neighborhoodsOf(places.filter(place => !isHiddenCard(hidden, fromPlace(place))), city), [places, hidden, city]);
  const [open, setOpen] = useState<string | null>(null);
  const [every, setEvery] = useState(false);
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(335);
  // No neighborhood in half an answer does not say that the city has none.
  if (areas.length === 0) return partial && !waiting && onRetry
    ? <View style={s.apart}><ShelfMissing testID="city-neighborhoods-partial" text={`${listPartialEmptyTitle('places')}, so we cannot list the neighborhoods.`} onRetry={onRetry} /></View> : null;
  const shown = every ? areas : areas.slice(0, FIRST);
  // One size for all of them, so that they read as a list and not as a ranking.
  const longest = Math.max(...shown.map(area => displayWidth(area.name)));
  const size = Math.max(24, Math.min(50, Math.floor((width - 104) / longest))) / Math.max(1, fontScale);
  return (
    <View style={s.section} testID="city-neighborhoods">
      <ShelfTitle title="Neighborhoods" />
      <View style={s.rows} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        {shown.map(area => {
          const isOpen = open === area.name;
          return (
            <View key={area.name}>
              <Pressable accessibilityRole="button" accessibilityLabel={`${area.name}, ${area.places.length} places`} accessibilityState={{ expanded: isOpen }} aria-expanded={isOpen}
                onPress={() => setOpen(isOpen ? null : area.name)} style={({ pressed }) => [s.row, pressed && s.pressed]}>
                <Text style={[displayText(size), s.name]}>{area.name}</Text>
                <Text style={s.count}>{area.places.length}</Text>
                {isOpen ? <Minus size={26} strokeWidth={2.4} color={brand.ink} /> : <Plus size={26} strokeWidth={2.4} color={brand.ink} />}
              </Pressable>
              {isOpen && (
                <View style={s.places}>
                  {area.places.slice(0, LINES).map(place => <PlaceLine key={place.id} place={place} onOpen={onOpen} counted={!listed.has(place.id)} />)}
                  <Pressable accessibilityRole="link" style={({ pressed }) => [s.search, pressed && s.pressed]}
                    onPress={() => router.push({ pathname: '/search', params: { q: `${area.name} ${city}`, type: 'places' } } as never)}>
                    <Search size={19} strokeWidth={2.4} color={brand.paper} />
                    <Text style={s.searchText}>Search {area.name}</Text>
                  </Pressable>
                </View>
              )}
            </View>
          );
        })}
      </View>
      {areas.length > FIRST && !every && (
        <Pressable accessibilityRole="button" onPress={() => setEvery(true)} style={({ pressed }) => [s.more, pressed && s.pressed]}>
          <Text style={s.moreText}>{`Show all ${areas.length} neighborhoods`}</Text>
        </Pressable>
      )}
      {partial && <Text style={s.partial} testID="city-neighborhoods-partial">{listPartialNotice('places')}</Text>}
    </View>
  );
});

const s = StyleSheet.create({
  section: { paddingTop: 44 },
  apart: { paddingTop: 36 },
  partial: { marginTop: 12, marginHorizontal: 20, fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary },
  rows: { paddingHorizontal: 20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 62, borderTopWidth: 2, borderTopColor: brand.ink },
  name: { flex: 1, color: brand.ink },
  count: { fontSize: 19, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.secondary },
  places: { paddingBottom: 20 },
  search: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 10, minHeight: 50, borderRadius: 25, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: brand.ink },
  searchText: { ...voice.button, flexShrink: 1, color: brand.paper },
  more: { alignSelf: 'flex-start', marginLeft: 20, minHeight: 48, justifyContent: 'center' },
  moreText: { ...voice.button, color: brand.ink, textDecorationLine: 'underline' },
  pressed: { transform: [{ scale: 0.985 }], opacity: 0.75 },
});
