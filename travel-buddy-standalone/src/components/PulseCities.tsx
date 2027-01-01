import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { POPULAR } from '../lib/location/popularPlaces.ts';
import { cityCode } from '../lib/visuals/cityPhotos.ts';
import { spokenValue } from '../lib/spokenValue.ts';
import { useLocationContext } from '../context/LocationContext.tsx';
import { brand, corner, voice } from '../theme/brand.ts';
import type { Place } from '../lib/location/placeTypes.ts';
import { CityPhoto } from './ui/CityPhoto.tsx';
import { TicketTear } from './ui/Ticket.tsx';

const destinations = ['paris', 'bangkok', 'newyork', 'tokyo', 'bali', 'london', 'istanbul', 'lisbon', 'capetown', 'singapore']
  .map(id => POPULAR.find(place => place.id === 'pop-' + id))
  .filter((place): place is Place => Boolean(place));

/** A city as a boarding pass: its photograph, and on the stub its airport code and the time there now. */
function CityPass({ place, now, choose }: { place: Place; now: number; choose: () => void }) {
  const clock = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: place.timezone!, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    } catch { return null; }
  }, [place.timezone]);
  const parts = clock?.formatToParts?.(now);
  const hour = Number(parts?.find(part => part.type === 'hour')?.value) % 24;
  const minute = parts?.find(part => part.type === 'minute')?.value;
  const time = Number.isFinite(hour) && minute ? (hour % 12 || 12) + ':' + minute + (hour < 12 ? ' AM' : ' PM') : place.country;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={'Choose ' + place.name}
      accessibilityValue={spokenValue(time)} onPress={choose}
      style={({ pressed }) => [s.pass, pressed && s.pressed]}>
      <CityPhoto city={place.name} width={520} height={560} style={s.photo}>
        <Text style={s.name}>{place.name}</Text>
      </CityPhoto>
      <TicketTear ground={brand.paper} line="#5A5A62" />
      <View style={s.stub}>
        <Text style={s.code} aria-hidden>{cityCode(place.name)}</Text>
        <Text style={s.time}>{time}</Text>
      </View>
    </Pressable>
  );
}

export function PulseCities({ activeCity, focused }: { activeCity: string | null; focused: boolean }) {
  const { openCityPicker, setManualCity } = useLocationContext();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!focused) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(interval);
  }, [focused]);
  return (
    <View style={s.group}>
      <View style={s.header}>
        <Text accessibilityRole="header" style={s.title}>Around the world</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="See all cities" style={s.all} onPress={openCityPicker}>
          <Text style={s.action}>See all</Text>
        </Pressable>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.row}
        decelerationRate="fast" snapToInterval={PASS + GAP}>
        {destinations.filter(p => p.city !== activeCity).map(place =>
          <CityPass key={place.id} place={place} now={now} choose={() => { void setManualCity(place).catch(openCityPicker); }} />
        )}
      </ScrollView>
    </View>
  );
}

const PASS = 226, GAP = 12;

const s = StyleSheet.create({
  group: { gap: 14, paddingTop: 34 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, gap: 8, flexWrap: 'wrap' },
  title: { ...voice.section, color: brand.ink, flexShrink: 1 },
  action: { color: brand.strong, fontWeight: '700', fontSize: 15, letterSpacing: -0.3 },
  all: { justifyContent: 'center', minHeight: 44, minWidth: 44 },
  row: { gap: GAP, paddingHorizontal: 20 },
  pass: { width: PASS, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  photo: { height: 232, justifyContent: 'flex-end', padding: 18, paddingBottom: 10 },
  name: { ...voice.section, fontSize: 30, lineHeight: 34, color: brand.paper },
  stub: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, paddingHorizontal: 18, paddingBottom: 15, marginTop: -3 },
  code: { ...voice.code, color: brand.paper },
  time: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.3, fontVariant: ['tabular-nums'], color: brand.onInk, flexShrink: 1, textAlign: 'right' },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
