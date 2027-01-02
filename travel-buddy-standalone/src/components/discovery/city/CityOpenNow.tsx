import React, { memo, useContext, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { getDiscoveryPlaces, type DiscoveryContextMode, type DiscoveryIntentMode, type DiscoveryPlace } from '../../../services/discovery.ts';
import { CardsInViewContext, useCardsInView } from '../../../hooks/useCardRecheck.ts';
import { isWithdrawn, useGivenPlaceRecheck } from '../../../hooks/useGivenPlaceRecheck.ts';
import { isPartial, listPartialEmptyTitle, listPartialNotice } from '../../../services/discoveryCoverageNotice.ts';
import { fromPlace, isHiddenCard, useHiddenChoices } from '../../../services/hiddenChoices.ts';
import { brand, voice } from '../../../theme/brand.ts';
import { PlaceLine } from './PlaceLine.tsx';
import { ShelfMissing, ShelfTitle } from './CityShelf.tsx';
import { useCityRead } from './useCityRead.ts';

const FIRST = 4;

interface CityOpenNowProps {
  city: string;
  lat?: number | null;
  lng?: number | null;
  contextMode?: DiscoveryContextMode | null;
  intentMode?: DiscoveryIntentMode | null;
  refreshKey: number;
  /** Places that the list of this page draws and reports. */
  listed: ReadonlySet<string>;
  onOpen: (place: DiscoveryPlace) => void;
}

/**
 * What should be open at this moment, on a band of ink across the page: the same list as the For You tab, asked with its
 * "Open now (est.)" filter. The hours are a listing and nobody checked the door, so it says "likely" (lead ruling D-67).
 */
export const CityOpenNow = memo(function CityOpenNow({ city, lat, lng, contextMode, intentMode, refreshKey, listed, onOpen }: CityOpenNowProps) {
  const read = useCityRead<{ open: DiscoveryPlace[]; partial: boolean }>(async signal => {
    const answer = await getDiscoveryPlaces(city, 'for_you', { radiusKm: 25, openNow: true, minRating: null, sortBy: null, ...(intentMode ? { intentMode } : {}) },
      1, contextMode, null, null, null, lat, lng, null, null, false, undefined, { signal });
    if (!answer.ok || answer.data.refusal?.coverage === 'nothing') return null;
    // A place whose hours nobody knows is not open.
    return { open: answer.data.places.filter(place => place.isOpenNow === true), partial: isPartial(answer.data.refusal) };
  }, refreshKey, lat != null || lng != null);
  const hidden = useHiddenChoices(), own = useCardsInView(), cards = useContext(CardsInViewContext) ?? own;
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [every, setEvery] = useState(false);
  const [wide, setWide] = useState(false); // room for two beside each other
  const found = useMemo(() => read.data?.open ?? [], [read.data]), partial = read.data?.partial ?? false;
  useGivenPlaceRecheck(cards, city, found, ids => setGone(last => new Set([...last, ...ids])));
  const places = found.filter(place => !isWithdrawn(place, gone) && !isHiddenCard(hidden, fromPlace(place)));
  if (read.status === 'failed') return <View style={s.apart}><ShelfMissing testID="city-open-now-missing" text="We could not check what is open now." onRetry={read.again} /></View>;
  // Nothing found in half an answer does not say that nothing is open.
  if (read.status === 'ready' && places.length === 0 && partial) return <View style={s.apart}><ShelfMissing testID="city-open-now-partial" text={`${listPartialEmptyTitle('places')}, so we cannot say what is open.`} onRetry={read.again} /></View>;
  if (read.status === 'ready' && places.length === 0) return null;
  return (
    <View style={s.band} testID="city-open-now">
      <ShelfTitle onInk title="Likely open now" note="An estimate from the opening hours each place lists." />
      <View style={[s.lines, wide && s.pairs]} onLayout={event => setWide(event.nativeEvent.layout.width >= 560)}>
        {read.status === 'loading' ? [0, 1, 2].map(at => (
          <View key={at} style={s.waiting} aria-hidden>
            <View style={s.waitingPicture} />
            <View style={s.waitingWords}><View style={s.waitingName} /><View style={s.waitingFacts} /></View>
          </View>
        )) : (every ? places : places.slice(0, FIRST)).map(place => (
          <View key={place.id} style={wide && s.half}><PlaceLine place={place} onOpen={onOpen} onInk where={place.neighborhood} counted={!listed.has(place.id)} /></View>
        ))}
      </View>
      {partial && <Text style={s.partial} testID="city-open-now-partial">{listPartialNotice('places')}</Text>}
      {places.length > FIRST && !every && (
        <Pressable accessibilityRole="button" onPress={() => setEvery(true)} style={({ pressed }) => [s.more, pressed && s.pressed]}>
          <Text style={s.moreText}>{`Show ${places.length - FIRST} more`}</Text>
        </Pressable>
      )}
    </View>
  );
});

const s = StyleSheet.create({
  apart: { paddingTop: 36 },
  band: { marginTop: 44, paddingTop: 36, paddingBottom: 34, backgroundColor: brand.ink },
  lines: { paddingHorizontal: 20 },
  pairs: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20 },
  half: { flexGrow: 1, flexBasis: '45%', maxWidth: '50%' },
  waiting: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 15, paddingVertical: 7 },
  waitingPicture: { width: 72, height: 72, borderRadius: 18, backgroundColor: brand.inkLine },
  waitingWords: { flex: 1, gap: 9 },
  waitingName: { height: 18, width: '70%', borderRadius: 9, backgroundColor: brand.inkLine },
  waitingFacts: { height: 14, width: '45%', borderRadius: 7, backgroundColor: brand.inkLine },
  partial: { marginTop: 12, marginHorizontal: 20, fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.onInk },
  more: { alignSelf: 'flex-start', marginLeft: 20, marginTop: 14, minHeight: 50, borderRadius: 25, paddingHorizontal: 22, justifyContent: 'center', backgroundColor: brand.paper },
  moreText: { ...voice.button, color: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});
