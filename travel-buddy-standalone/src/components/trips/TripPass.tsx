/**
 * TripPass: a trip as a boarding pass. The photograph of the place and the name of the trip above the tear line; the
 * airport code, the place and the days of travel on the stub.
 *
 * Picture, in order: the traveller's own cover, the photograph of the city, a travel scene. A pass is never blank.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ArrowRight, Users } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { cityCode, cityPhotoUri, type SceneName } from '../../lib/visuals/cityPhotos.ts';
import { formatISODay, fromISODate } from '../../lib/dateTime/formatters.ts';
import { formatTripDateRange } from '../../lib/tripDateFormat.ts';
import { deriveTripDisplayStatus, tripStatusLabel } from '../../lib/tripStatus.ts';
import { CachedImage } from '../CachedImage.tsx';
import { PhotoShade } from '../events/PhotoShade.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { TicketTear } from '../ui/Ticket.tsx';

export interface TripPassProps {
  id: string;
  title: string;
  destinationCity?: string | null;
  destinationCountry?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  timezone?: string | null;
  status?: string | null;
  coverUrl?: string | null;
  memberCount?: number | null;
  /** The next trip gets the tall photograph. */
  tall?: boolean;
  /** The page already shows the photograph of this city, so the pass shows the way there. */
  cityShown?: boolean;
  onPress: () => void;
}

/** For a city without a photograph of its own: only scenes that could be anywhere, a known coast would stand under the wrong name. The same trip keeps its scene. */
const SCENES: readonly SceneName[] = ['wing', 'sunset', 'trail'];
export function sceneFor(id: string | null | undefined): SceneName {
  let sum = 0;
  for (const letter of id ?? '') sum += letter.charCodeAt(0);
  return SCENES[sum % SCENES.length];
}

const DAY = { month: 'short', day: 'numeric' } as const;
const day = (date?: string | null) => (date && fromISODate(date) ? formatISODay(date, undefined, DAY) : null);

/** The first day large, the last one under it. The value of the pass says both to a screen reader, with the year. */
function Days({ startDate, endDate }: Pick<TripPassProps, 'startDate' | 'endDate'>) {
  const from = day(startDate), to = from ? day(endDate) : null;
  return (
    <>
      <Text style={s.day}>{from ?? 'Dates TBD'}</Text>
      {to && to !== from ? <Text style={s.small}>to {to}</Text> : null}
    </>
  );
}

export function TripPass({
  id, title, destinationCity, destinationCountry, startDate, endDate, timezone, status, coverUrl, memberCount, tall, cityShown, onPress,
}: TripPassProps) {
  'use no memo'; // The status depends on today's date, which the compiler would keep.
  const [broken, setBroken] = useState<string | null>(null);
  const city = destinationCity ?? '';
  const place = [city, destinationCountry].filter(Boolean).join(', ');
  const shownStatus = status ? deriveTripDisplayStatus(status, endDate, timezone) : null;
  const statusWords = shownStatus ? tripStatusLabel(shownStatus) : null;
  const members = memberCount && memberCount > 0 ? `${memberCount} member${memberCount !== 1 ? 's' : ''}` : null;
  const cover = coverUrl && broken !== coverUrl ? coverUrl : null;
  // Under a cover of its own no second photograph is fetched.
  const scenery = cover ? {} : cityPhotoUri(city) ? (cityShown ? { scene: 'wing' as const } : { city }) : { scene: sceneFor(id) };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, place].filter(Boolean).join(', ')}
      accessibilityValue={{ text: [statusWords, formatTripDateRange(startDate, endDate), members].filter(Boolean).join(', ') }}
      onPress={onPress}
      style={({ pressed }) => [s.pass, pressed && s.pressed]}
    >
      <CityPhoto {...scenery} width={900} height={620} style={[s.photo, tall && s.photoTall]} shade={cover ? 'none' : 'foot'}>
        {cover ? (
          <>
            <CachedImage source={{ uri: cover }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setBroken(cover)} />
            <PhotoShade shade="foot" />
          </>
        ) : null}
        {statusWords ? (
          <View style={[s.status, shownStatus === 'active' && s.statusOn]}>
            <Text style={s.statusText}>{statusWords}</Text>
          </View>
        ) : null}
        <Text style={[s.title, tall && s.titleTall]} numberOfLines={3}>{title}</Text>
      </CityPhoto>
      <TicketTear ground={brand.paper} line="#5A5A62" />
      <View style={s.stub}>
        <View style={s.where}>
          {city ? <Text style={s.code} aria-hidden>{cityCode(city)}</Text> : null}
          {place ? <Text style={s.small} numberOfLines={2}>{place}</Text> : null}
        </View>
        <View style={s.when}>
          <Days startDate={startDate} endDate={endDate} />
          {members ? (
            <View style={s.members}>
              <Users size={14} strokeWidth={2.2} color={brand.onInk} />
              <Text style={s.small}>{members}</Text>
            </View>
          ) : null}
        </View>
        <View style={s.go}><ArrowRight size={21} strokeWidth={2.3} color={brand.ink} /></View>
      </View>
    </Pressable>
  );
}

/** The shape of a pass while the trips are on their way. */
export function TripPassSkeleton({ tall }: { tall?: boolean }) {
  return (
    <View style={[s.pass, s.passWaiting]} aria-hidden>
      <ShimmerBox height={tall ? 236 : 150} borderRadius={0} />
      <TicketTear ground={brand.paper} line="#A9A9B1" />
      <View style={s.stub}>
        <View style={[s.where, s.gap]}><ShimmerBox height={32} width={78} /><ShimmerBox height={13} width={110} /></View>
        <View style={[s.when, s.gap]}><ShimmerBox height={20} width={64} /><ShimmerBox height={13} width={52} /></View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  pass: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  passWaiting: { backgroundColor: brand.soft },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
  photo: { minHeight: 172, justifyContent: 'flex-end', paddingHorizontal: 20, paddingTop: 62, paddingBottom: 8 },
  photoTall: { minHeight: 264 },
  title: { ...voice.section, color: brand.paper },
  titleTall: { fontSize: 34, lineHeight: 37, fontWeight: '900', letterSpacing: -1.3 },
  status: { position: 'absolute', top: 14, left: 14, borderRadius: 15, paddingHorizontal: 13, paddingVertical: 6, backgroundColor: brand.paper },
  statusOn: { backgroundColor: brand.orange },
  statusText: { ...voice.print, fontSize: 13, fontWeight: '700', color: brand.ink },
  stub: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10, rowGap: 12, paddingLeft: 20, paddingRight: 16, paddingBottom: 18, marginTop: -2 },
  where: { flexGrow: 1.3, flexShrink: 1, flexBasis: 100 },
  code: { ...voice.code, color: brand.paper },
  when: { flexGrow: 1, flexShrink: 1, flexBasis: 80 },
  day: { ...voice.card, color: brand.paper },
  small: { fontSize: 13.5, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.onInk, flexShrink: 1 },
  members: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
  go: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  gap: { gap: 9 },
});
