import React, { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowUpRight, Users } from 'lucide-react-native';
import { useRentABuddyFlag } from '../../../hooks/useRentABuddyFlag.ts';
import { searchBuddies, type BuddyProfile } from '../../../services/rentABuddy.ts';
import { EventMenuScrollView } from '../../../features/eventMenu/EventMenuScrollView.tsx';
import { brand, corner, displayText, voice } from '../../../theme/brand.ts';
import { CachedImage } from '../../CachedImage.tsx';
import { PhotoShade } from '../../events/PhotoShade.tsx';
import { CityPhoto } from '../../ui/CityPhoto.tsx';
import { ShelfMissing } from './CityShelf.tsx';
import { useCityRead } from './useCityRead.ts';

const MOST = 8;

function Portrait({ buddy }: { buddy: BuddyProfile }) {
  const [failed, setFailed] = useState(false);
  const name = buddy.displayName?.trim() || 'Buddy';
  const speaks = buddy.languages?.slice(0, 2).join(', ');
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[name, buddy.availableNow && 'free now', speaks && `speaks ${speaks}`].filter(Boolean).join(', ')}
      onPress={() => router.push(`/(rent-a-buddy)/buddy/${buddy.id}` as never)} style={({ pressed }) => [s.portrait, pressed && s.pressed]}>
      <CityPhoto shade="none" style={StyleSheet.absoluteFill}
        fallback={<View style={s.nobody}><Text style={s.letter} aria-hidden>{name.charAt(0).toUpperCase()}</Text></View>}>
        {buddy.coverPhotoUrl && !failed ? <CachedImage source={{ uri: buddy.coverPhotoUrl }} thumbnailWidth={320} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setFailed(true)} /> : null}
        <PhotoShade shade="foot" />
      </CityPhoto>
      {buddy.availableNow ? <View style={s.free}><Text style={s.freeText}>Free now</Text></View> : null}
      <Text style={s.name} numberOfLines={2}>{name}</Text>
    </Pressable>
  );
}

/** The Buddies of this city on orange: how many the server counts, their portraits, and the page with all of them. */
export const CityBuddies = memo(function CityBuddies({ city, refreshKey }: { city: string; refreshKey: number }) {
  const { fontScale } = useWindowDimensions();
  const read = useCityRead<{ buddies: BuddyProfile[]; total: number }>(async () => {
    const answer = await searchBuddies({ city, perPage: MOST, suggested: true });
    return answer.ok && answer.data ? { buddies: answer.data.buddies, total: answer.data.total } : null;
  }, refreshKey);
  if (read.status === 'failed') return <View style={s.apart}><ShelfMissing testID="city-buddies-missing" text={`The Buddies of ${city} did not load.`} onRetry={read.again} /></View>;
  if (read.status === 'loading') return <View style={[s.panel, s.waiting]} aria-hidden />;
  const { buddies, total } = read.data!;
  if (buddies.length === 0) return null;
  // It counts the marketplace, also those who do not want to be suggested and are not shown here. Never say fewer than are shown.
  const count = Math.max(total ?? 0, buddies.length);
  return (
    <View style={s.panel} testID="city-buddies">
      <Text accessibilityRole="header" style={[displayText(46 / Math.max(1, fontScale)), s.title]}>{`${count} ${count === 1 ? 'Buddy' : 'Buddies'} in ${city}`}</Text>
      <Text style={s.note}>Someone to show you around.</Text>
      <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} style={s.rail} contentContainerStyle={s.railIn}>
        {buddies.map(buddy => <Portrait key={buddy.id} buddy={buddy} />)}
      </EventMenuScrollView>
      <View style={s.buttons}>
        <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/(rent-a-buddy)/marketplace', params: { city } } as never)}
          style={({ pressed }) => [s.button, pressed && s.pressed]}>
          <Text style={s.buttonText}>See all Buddies</Text>
          <ArrowUpRight size={20} strokeWidth={2.4} color={brand.paper} />
        </Pressable>
      </View>
    </View>
  );
});

/** The Buddies, while Rent a Buddy is open, and the way to other travelers. */
export function CityPeople({ city, signedIn, refreshKey }: { city: string; signedIn: boolean; refreshKey: number }) {
  const buddiesOn = useRentABuddyFlag().enabled;
  return (
    <>
      {buddiesOn && <CityBuddies city={city} refreshKey={refreshKey} />}
      {signedIn && <FindTravelers under={buddiesOn} />}
    </>
  );
}

/** It is not of one city, and does not say so. */
function FindTravelers({ under }: { under: boolean }) {
  return (
    <Pressable accessibilityRole="link" onPress={() => router.push('/discover' as never)} style={({ pressed }) => [s.travelers, !under && s.first, pressed && s.pressed]}>
      <Users size={26} strokeWidth={2.2} color={brand.ink} />
      <Text style={s.travelersText}>Find travelers</Text>
      <ArrowUpRight size={22} strokeWidth={2.3} color={brand.ink} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  apart: { paddingTop: 36 },
  panel: { marginTop: 44, marginHorizontal: 16, paddingTop: 26, paddingBottom: 20, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.orange },
  waiting: { height: 380, backgroundColor: brand.tint },
  title: { color: brand.ink, paddingHorizontal: 20 },
  note: { marginTop: 8, paddingHorizontal: 20, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.3, color: brand.ink },
  rail: { marginTop: 20 },
  railIn: { gap: 10, paddingHorizontal: 20 },
  portrait: { width: 132, height: 168, borderRadius: 22, overflow: 'hidden', justifyContent: 'flex-end', padding: 13, backgroundColor: brand.ink },
  nobody: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  letter: { ...displayText(64), color: brand.accent },
  name: { ...voice.card, fontSize: 19, lineHeight: 22, color: brand.paper },
  free: { position: 'absolute', top: 10, left: 10, minHeight: 28, borderRadius: 14, paddingHorizontal: 11, justifyContent: 'center', backgroundColor: brand.paper },
  freeText: { ...voice.print, fontSize: 13, fontWeight: '700', color: brand.ink },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 18, paddingHorizontal: 20 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 54, borderRadius: 27, paddingHorizontal: 24, paddingVertical: 14, backgroundColor: brand.ink },
  buttonText: { ...voice.button, fontSize: 17, flexShrink: 1, color: brand.paper },
  travelers: { marginTop: 10, marginHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 76, borderRadius: corner.tile, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: brand.tint },
  first: { marginTop: 44 },
  travelersText: { ...voice.card, flex: 1, color: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
});
