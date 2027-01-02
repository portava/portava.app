import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { Place } from '../../lib/location/placeTypes.ts';
import { cityCode } from '../../lib/visuals/cityPhotos.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { DestinationTime } from './DestinationTime.tsx';

type Shape = 'tall' | 'wide' | 'small';
const GAP = 10;
/** The rows repeat in this order; `mirrored` puts the tall one on the right, so that no two rows that touch are alike. */
const ROWS = [{ kind: 'three', take: 3, mirrored: false }, { kind: 'one', take: 1, mirrored: false }, { kind: 'three', take: 3, mirrored: true }, { kind: 'two', take: 2, mirrored: false }] as const;

/** Every city gets a place, also at the end of a list of any length: what is left over fills one row. */
function rowsOf(places: readonly Place[]) {
  const rows: Array<{ kind: 'one' | 'two' | 'three'; mirrored: boolean; places: Place[] }> = [];
  for (let at = 0, i = 0; at < places.length; i++) {
    const { kind, take, mirrored } = ROWS[i % ROWS.length]!;
    const some = places.slice(at, at + take);
    rows.push({ kind: some.length === take ? kind : some.length === 2 ? 'two' : 'one', mirrored, places: some });
    at += take;
  }
  return rows;
}

function CityTile({ place, shape, room, now, choose }: { place: Place; shape: Shape; room: number; now: number; choose: () => void }) {
  const { fontScale } = useWindowDimensions();
  const longest = Math.max(...place.name.split(/\s+/).map(word => word.length));
  const size = Math.max(15, Math.min(shape === 'small' ? 25 : 38, Math.floor((room - 32) / (longest * 0.57))) / Math.max(1, fontScale));
  const letters = Math.min(82, Math.floor(room / 2.3)); // three capitals as wide as a small tile
  const country = place.country && place.country !== place.name ? place.country : null;
  return (
    <Pressable accessibilityRole="button" onPress={choose}
      style={({ pressed }) => [s.tile, shape === 'tall' ? s.tall : shape === 'wide' ? s.wide : s.small, pressed && s.pressed]}>
      <CityPhoto city={place.name} width={shape === 'wide' ? 900 : 560} height={shape === 'tall' ? 820 : 420} style={StyleSheet.absoluteFill}
        fallback={<Text aria-hidden numberOfLines={1} ellipsizeMode="clip" maxFontSizeMultiplier={1} style={[s.code, shape === 'small' && [s.codeSmall, { fontSize: letters, lineHeight: letters + 4 }]]}>{cityCode(place.name)}</Text>} />
      <View style={shape === 'wide' ? s.wideWords : s.words}>
        <View style={s.name}>
          <Text style={[displayText(size), s.light]}>{place.name}</Text>
          {country && <Text style={[s.country, shape === 'small' && s.unseen]}>{country}</Text>}
        </View>
        <DestinationTime timezone={place.timezone} now={now} large={shape !== 'small'} />
      </View>
    </Pressable>
  );
}

/** Somewhere to start: each city as its own photograph, in tiles of three sizes, with the time it is there. */
export function DestinationMosaic({ places, onPick }: { places: readonly Place[]; onPick: (place: Place) => void }) {
  const { width: windowWidth } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720) - 32);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    // One tick per minute for the entire list, in sync with the device clock.
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      timer = setTimeout(tick, 60_000 - (time % 60_000));
    };
    tick();
    return () => clearTimeout(timer);
  }, []);
  const half = (width - GAP) / 2;
  const tile = (place: Place, shape: Shape, room: number) =>
    <CityTile key={place.id} place={place} shape={shape} room={room} now={now} choose={() => onPick(place)} />;
  return (
    <View style={s.group} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <Text accessibilityRole="header" style={s.title}>Pick a destination</Text>
      {rowsOf(places).map(row => {
        const [first, second, third] = row.places;
        if (row.kind === 'one') return tile(first!, 'wide', width * 0.62);
        if (row.kind === 'two') return <View key={first!.id} style={s.row}><View style={s.cell}>{tile(first!, 'small', half)}</View><View style={s.cell}>{tile(second!, 'small', half)}</View></View>;
        return (
          <View key={first!.id} style={[s.row, row.mirrored && s.mirrored]}>
            <View style={s.cellWide}>{tile(first!, 'tall', half * 1.1)}</View>
            <View style={s.cell}>{tile(second!, 'small', half * 0.9)}{tile(third!, 'small', half * 0.9)}</View>
          </View>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  group: { alignSelf: 'stretch', gap: GAP },
  title: { ...voice.section, color: brand.ink, marginBottom: 4, marginHorizontal: 4 },
  row: { flexDirection: 'row', gap: GAP },
  mirrored: { flexDirection: 'row-reverse' },
  cell: { flex: 1, minWidth: 0, gap: GAP },
  cellWide: { flex: 1.22, minWidth: 0 },
  tile: { borderRadius: corner.tile, overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: brand.ink },
  tall: { flex: 1, minHeight: 296 },
  wide: { minHeight: 176 },
  small: { flexGrow: 1, minHeight: 143 },
  words: { paddingHorizontal: 16, paddingBottom: 14, paddingTop: 34, gap: 3 },
  wideWords: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', columnGap: 12, paddingHorizontal: 18, paddingBottom: 16, paddingTop: 40 },
  name: { flexShrink: 1 },
  light: { color: brand.paper },
  country: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: '#E4E4E8' },
  // Read out and not drawn: a small tile has room for the name and the time.
  unseen: { position: 'absolute', width: 1, height: 1, opacity: 0 },
  code: { position: 'absolute', top: -12, right: -8, fontSize: 118, lineHeight: 122, fontWeight: '900', letterSpacing: -8, color: brand.paper, opacity: 0.2 },
  codeSmall: { letterSpacing: -4.5, top: -4, right: -2 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
