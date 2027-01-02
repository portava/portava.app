/**
 * Discovery Trending — what is gaining travel relevance in a city now (owner
 * decision 2026-10-04: Trending is a user-facing feature; `11` §4; `03` §1).
 *
 * The four lists are the server's: popular now (by location), for you, emerging
 * (places AND Trails) and neighbourhoods (Local Pulse). Each row shows the
 * state and the server's own reason sentence and NOTHING ELSE — no count, no
 * score (`11` §4), and nothing the server withheld under Q12's floors.
 *
 * Switched off, the screen says Trending isn't available; a list with no
 * current run says why; a failed read says so with Retry. None of the three is
 * ever drawn as "nothing is trending".
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { FormScrollView } from '../../../components/ui/FormScrollView.tsx';
import { EyeOff, MapPin, Minus, Route as RouteIcon, TrendingUp, WifiOff } from 'lucide-react-native';

import { HideCardMenu } from '../../../components/compass/HideCardMenu.tsx';
import { fromFeedback, isHiddenCard, useHiddenChoices } from '../../../services/hiddenChoices.ts';
import { brand, corner, displayText, voice } from '../../../theme/brand.ts'; import { avatar } from '../../../theme/tokens.ts';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { choice, FieldInput } from '../../../components/ui/formKit.tsx'; import { CachedImage } from '../../../components/CachedImage.tsx'; import { ShimmerBox } from '../../../components/ui/ShimmerBox.tsx'; import { TicketShape } from '../../../components/ui/Ticket.tsx'; import { CityPhoto } from '../../../components/ui/CityPhoto.tsx'; import { cityPhotoUri } from '../../../lib/visuals/cityPhotos.ts';
import { COLUMN, EDGE, Section, TicketCard, Words } from '../../../components/place/PhotoPage.tsx'; import { Notice } from '../trails/look.tsx'; import { fetchStop, pictureOf } from '../trails/stop.ts';
import type { ApiRead } from '../shared/discoveryApi.ts';
import { usePlaceName, placeLabel, fetchPlaceName } from '../shared/placeNames.ts';
import {
  fetchTrending, unavailableCopy, trendingReadCopy, stateLabel, ACTION_LABEL, TRENDING_ACTIONS,
  type TrendingAction, type TrendingList,
} from './trendingApi.ts';
import { webState } from '../../../lib/spokenOnWeb.ts';

interface Props {
  initialDestination?: string | null;
  onNavigate: (href: string) => void;
  load?: typeof fetchTrending;
  loadPlaceName?: typeof fetchPlaceName;
}

export function TrendingView(props: Props) {
  const viewer = usePrivateSurfaceKey();
  return <ViewerTrends key={viewer} {...props}/>;
}

function ViewerTrends({ initialDestination = null, onNavigate, load = fetchTrending, loadPlaceName = fetchStop }: Props) {
  const [destination, setDestination] = useState(initialDestination ?? '');
  const [shown, setShown] = useState(initialDestination ?? '');
  const [action, setAction] = useState<TrendingAction>('places');
  const [read, setRead] = useState<ApiRead<TrendingList> | undefined | null>(null);
  const generation = useRef(0);

  const run = useCallback(async (a: TrendingAction, d: string) => {
    const request = ++generation.current;
    if (!d.trim()) { setRead(null); return; }
    setRead(undefined);
    try {
      const answer = await load(a, d.trim());
      if (request === generation.current) setRead(answer);
    } catch {
      if (request === generation.current) setRead({ state: 'unavailable', detail: 'Connection interrupted. Please try again.' });
    }
  }, [load]);

  useEffect(() => { void run(action, shown); return () => { generation.current++; }; }, [run, action, shown]);

  return (
    <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets testID="trending-view" contentContainerStyle={s.page} showsVerticalScrollIndicator={false}>
      <View style={s.column}>
        {/* The city they look at, wide open, with its name to change on it. */}
        <CityPhoto city={shown || null} scene={cityPhotoUri(shown) ? undefined : 'crowd'} shade="hero" width={1400} height={760} style={s.city}>
          <View>
            <Text accessibilityRole="header" style={s.cityName} numberOfLines={2}>{shown ? shown.charAt(0).toUpperCase() + shown.slice(1) : 'Which city?'}</Text>
            {shown && !cityPhotoUri(shown) ? <Text style={s.aboutPhoto}>Illustrative photo, not of this city</Text> : null}
          </View>
          <View>
            <FieldInput
              style={s.field} value={destination} onChangeText={setDestination} placeholder="City"
              returnKeyType="search" onSubmitEditing={() => setShown(destination.trim())}
              accessibilityLabel="City to see what is trending in" testID="trending-destination"
            />
            <View style={s.inField} pointerEvents="none"><MapPin size={20} strokeWidth={2.3} color={brand.ink} /></View>
          </View>
        </CityPhoto>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.tabs} contentContainerStyle={s.tabRow} accessibilityRole="tablist" keyboardShouldPersistTaps="handled">
        {TRENDING_ACTIONS.map((a) => (
          <Pressable
            key={a} style={({ pressed }) => [s.tab, action === a && choice.on, pressed && choice.pressed]} onPress={() => setAction(a)}
            accessibilityRole="tab" accessibilityState={{ selected: action === a }} {...webState({ selected: action === a }, 'tab')} testID={`trending-tab-${a}`}
          >
            <Text style={[s.tabText, action === a && choice.textOn]}>{ACTION_LABEL[a]}</Text>
          </Pressable>
        ))}
      </ScrollView>

      {read !== undefined && read !== null && read.state === 'ok' && !read.data.unavailable ? (
        <TrendingLists list={read.data} onNavigate={onNavigate} loadPlaceName={loadPlaceName} />
      ) : (
        <View style={s.column}>
          {read === null ? (
            <Notice icon={MapPin} testID="trending-no-city" text="Choose a city to see what is trending there." />
          ) : read === undefined ? (
            <View testID="trending-loading" accessible accessibilityRole="progressbar" accessibilityLabel="Loading" style={s.waiting}>
              {[0, 1, 2].map((n) => <View key={n} style={s.row}><ShimmerBox width={96} height={96} borderRadius={corner.tile} /><View style={s.waitWords}><ShimmerBox width="80%" height={22} borderRadius={9} /><ShimmerBox width="56%" height={16} borderRadius={8} /></View></View>)}
            </View>
          ) : read.state !== 'ok' ? (
            <View testID={read.state === 'off' ? 'trending-off' : 'trending-unavailable'}>
              <Notice icon={read.state === 'off' ? TrendingUp : WifiOff} text={trendingReadCopy(read)} action={read.state === 'unavailable' ? { label: 'Try again', onPress: () => { void run(action, shown); }, testID: 'trending-retry' } : undefined} />
            </View>
          ) : read.data.unavailable ? (
            <Notice icon={TrendingUp} testID="trending-list-unavailable" text={unavailableCopy(read.data.unavailable, shown)} />
          ) : null}
        </View>
      )}
    </FormScrollView>
  );
}

function TrendingLists({ list, onNavigate, loadPlaceName }: { list: TrendingList; onNavigate: (href: string) => void; loadPlaceName: typeof fetchPlaceName }) {
  const hidden = useHiddenChoices();
  const places = list.places.filter((p) => !isHiddenCard(hidden, fromFeedback(p.feedback)));
  if (list.places.length > 0 && places.length + list.areas.length + list.trails.length === 0) {
    return <View style={s.column}><Notice icon={EyeOff} testID="trending-all-hidden" text="You chose to hide what is trending here." /></View>;
  }
  const nothing = list.places.length === 0 && list.areas.length === 0 && list.trails.length === 0;
  if (nothing) {
    return <View style={s.column}><Notice icon={Minus} testID="trending-empty" text="Nothing here is clearly gaining right now." /></View>;
  }
  return (
    <View>
      {list.action === 'for-you' && list.basis === 'none' ? (
        <View style={[s.column, s.note]}><Words quiet testID="trending-basis-none">Not personalised yet, shown as for everyone.</Words></View>
      ) : null}
      {list.areas.length > 0 ? (
        <Section style={s.first}>
          <View style={s.list}>
            {list.areas.map((a) => (
              <View key={a.area} testID={`trending-area-${a.area}`} style={s.area}>
                <Text style={s.areaName}>{a.area}</Text>
                <Text style={s.reason}>{stateLabel(a.state)} · {a.reason.text}</Text>
              </View>
            ))}
          </View>
        </Section>
      ) : null}
      {places.length > 0 ? (
        <Section style={s.first}>
          <View style={s.list}>
            {places.map((p) => (
              <View key={p.placeId} style={s.row}>
                <Pressable style={({ pressed }) => [s.place, pressed && choice.pressed]} onPress={() => onNavigate(`/place/${encodeURIComponent(p.placeId)}`)} accessibilityRole="button" testID={`trending-place-${p.placeId}`}>
                  <TrendingPlaceBody id={p.placeId} load={loadPlaceName} words={`${stateLabel(p.state)} · ${p.reason.text}`} />
                </Pressable>
                <HideCardMenu card={fromFeedback(p.feedback)} label="Hide this category" />
              </View>
            ))}
          </View>
        </Section>
      ) : null}
      {list.trails.length > 0 ? (
        <Section title="Emerging Trails">
          <View style={s.trails}>
            {list.trails.map((tr) => <TicketCard key={tr.trailId} icon={RouteIcon} title={tr.reason.text} onPress={() => onNavigate(`/trails/${encodeURIComponent(tr.trailId)}`)} testID={`trending-trail-${tr.trailId}`} />)}
          </View>
        </Section>
      ) : null}
      {list.action === 'emerging' && list.trailsUnavailable ? (
        <View style={[s.column, s.note]}><Words quiet testID="trending-trails-unavailable">Emerging Trails couldn't be checked.</Words></View>
      ) : null}
    </View>
  );
}

function TrendingPlaceBody({ id, load, words }: { id: string; load: typeof fetchPlaceName; words: string }) {
  const place = usePlaceName(id, load), picture = pictureOf(place.state === 'ok' ? place.data : null);
  return (
    <>
      {picture ? <CachedImage source={{ uri: picture }} thumbnailWidth={400} style={s.photo} resizeMode="cover" fallbackLabel="" /> : (
        <View style={[s.photo, s.bare]}><View style={s.mark}><View style={StyleSheet.absoluteFill}><TicketShape width={56} height={40} tilted /></View><View><MapPin size={22} strokeWidth={2.2} color={brand.ink} /></View></View></View>
      )}
      <View style={s.words}>
        <Text style={place.state === 'ok' ? s.name : s.reason} numberOfLines={3}>{placeLabel(place)}</Text>
        <Text style={s.reason}>{words}</Text>
      </View>
    </>
  );
}

const s = StyleSheet.create({
  page: { paddingTop: 8, paddingBottom: 64 },
  column: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE },
  city: { minHeight: 250, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'flex-end', gap: 14, padding: 14 },
  cityName: { ...displayText(46), color: brand.paper, paddingHorizontal: 6 },
  aboutPhoto: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: brand.paper, paddingHorizontal: 6 },
  field: { paddingLeft: 46, backgroundColor: brand.paper },
  inField: { position: 'absolute', left: 16, top: 0, bottom: 0, justifyContent: 'center' },
  tabs: { flexGrow: 0, flexShrink: 0, marginTop: 12, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  tabRow: { gap: 6, paddingHorizontal: EDGE - 2 },
  tab: { minHeight: 46, borderRadius: 23, paddingHorizontal: 17, justifyContent: 'center' },
  tabText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.secondary },
  waiting: { gap: 18, marginTop: 24 },
  waitWords: { flex: 1, gap: 9 },
  first: { marginTop: 24 },
  note: { marginTop: 18 },
  list: { gap: 18 },
  area: { gap: 3 },
  areaName: { ...displayText(30), color: brand.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  place: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 16 },
  photo: { width: 96, height: 96, borderRadius: corner.tile, backgroundColor: brand.soft, overflow: 'hidden' },
  bare: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  mark: { width: 56, height: avatar.s40, alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, minWidth: 0, gap: 4 },
  name: { ...voice.card, color: brand.ink },
  reason: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary },
  trails: { gap: 10 },
});
