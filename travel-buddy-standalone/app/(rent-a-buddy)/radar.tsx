/**
 * Match Me: everybody who is free now in the city, on a radar.
 *
 * What stands on it is the approximate meeting area a Buddy chose, as the server returns it, and never where somebody
 * is. The page says so. Distances and directions are worked out here (radarGeometry.ts); no position is sent, and none
 * is asked for: the centre is the person only when the app already knows that they are in this city.
 */
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ArrowRight, ChevronDown, ListChecks, MapPin, RefreshCw } from 'lucide-react-native';
import { brand, corner, fitDisplay, voice } from '../../src/theme/brand';
import { avatar } from '../../src/theme/tokens';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar';
import { TiltHeading } from '../../src/components/ui/TiltHeading';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { RabGateRefusalState } from '../../src/components/rentabuddy/RabGateRefusalState';
import { AppointmentRow } from '../../src/components/rentBuddy/AppointmentRow';
import { BuddyPass } from '../../src/components/rentBuddy/BuddyPass';
import { BuddyRadar, useRadarPlan } from '../../src/components/rentBuddy/BuddyRadar';
import { BuddyRow, BuddyRowSkeleton } from '../../src/components/rentBuddy/BuddyRow';
import { FreeCities } from '../../src/components/rentBuddy/FreeCities';
import { MatchOutcome } from '../../src/components/rentBuddy/MatchOutcome';
import { MatchQuestions } from '../../src/components/rentBuddy/MatchQuestions';
import { ServiceChips } from '../../src/components/rentBuddy/ServiceChips';
import { areaDistance, radarCentre, type Centre } from '../../src/components/rentBuddy/radarGeometry';
import { partyOf, QUIZ_STEPS } from '../../src/components/rentBuddy/buddyQuiz';
import { useBuddyMatch } from '../../src/components/rentBuddy/useBuddyMatch';
import { useRadarPeople } from '../../src/components/rentBuddy/useRadarPeople';
import { useScreenReaderOn } from '../../src/components/rentBuddy/useScreenReaderOn';
import { ResolvedLocationContext } from '../../src/context/locationContextValue';
import { useBlockedIds } from '../../src/context/BlockedIdsContext';
import { useReducedMotionSetting } from '../../src/features/wall/hooks/useReducedMotionSetting';
import { useOnScreen } from '../../src/hooks/useIsOnScreen';
import { buddyServiceName } from '../../src/lib/buddyServices';
import { POPULAR } from '../../src/lib/location/popularPlaces';
import type { Place } from '../../src/lib/location/placeTypes';
import type { BuddyCategory, BuddyProfile } from '../../src/services/rentABuddy';
import { widthOf } from '../../src/components/rentBuddy/widthOf';

const FROM: Record<Centre['kind'], (city: string) => string> = {
  you: () => 'Distances from you',
  last: () => 'Distances from where you were last',
  city: city => `Distances from the center of ${city}`,
  middle: () => 'Distances from the middle of their areas',
};
const AWAY: Record<Centre['kind'], string> = { you: 'from you', last: 'from where you were last', city: 'from the center', middle: 'from the middle of the areas' };

/** "35.7" from the address bar. An empty one is none, and not 0. */
const numberOf = (text: string | undefined) => (text?.trim() ? Number(text) : undefined);

export default function BuddyRadarScreen() {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const shrink = Math.max(1, Math.min(fontScale, 1.35));
  const params = useLocalSearchParams<{ city?: string; lat?: string; lng?: string; quiz?: string; tripId?: string; bookingDate?: string }>();
  const here = useContext(ResolvedLocationContext);

  const [picked, setPicked] = useState<{ city: string; lat?: number; lng?: number; own?: boolean } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const city = (picked?.city ?? params.city ?? here?.place.city ?? '').trim();
  const [view, setView] = useState<'radar' | 'quiz' | 'matches'>(params.quiz === '1' ? 'quiz' : 'radar');
  const [service, setService] = useState<BuddyCategory | undefined>(undefined);
  const [chosen, setChosen] = useState<BuddyProfile | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);
  const [needsCity, setNeedsCity] = useState(false);

  const people = useRadarPeople(city);
  const match = useBuddyMatch(city);
  const { blockedIds, blockerIds } = useBlockedIds();

  const seen = useCallback((b: BuddyProfile) => !hidden.has(b.id) && !blockedIds.has(b.userId) && !blockerIds.has(b.userId), [hidden, blockedIds, blockerIds]);
  const everybody = useMemo(() => people.buddies.filter(seen), [people.buddies, seen]);
  const shown = useMemo(() => (service && view === 'radar' ? everybody.filter(b => b.categories.includes(service)) : everybody), [everybody, service, view]);
  const free = useMemo(() => new Set(everybody.map(b => b.id)), [everybody]);

  const lat = picked ? picked.lat : numberOf(params.lat), lng = picked ? picked.lng : numberOf(params.lng);
  const own = picked?.own, { place, coords, source } = here ?? {};
  // The areas of everybody, also of those a service leaves out: the centre must not jump when a chip is pressed.
  const centre = useMemo(() => radarCentre({
    city, chosen: { lat, lng, own },
    here: place ? { city: place.city, coords: coords ?? null, source: source ?? 'none' } : null,
    known: place && !source?.startsWith('gps') ? [place, ...POPULAR] : POPULAR,
    areas: [...people.areas.values()],
  }), [city, lat, lng, own, place, coords, source, people.areas]);

  // Without anybody on it the radar is a picture, and leaves the page to the ways on.
  const size = Math.round(Math.min(width, 480) * (!city || (people.state === 'ready' && everybody.length === 0) ? 0.68 : 1));
  const plan = useRadarPlan(centre, shown, people.areas, size);
  const km = useMemo(() => new Map([...(plan?.spots ?? []), ...(plan?.beyond ?? [])].map(p => [p.id, p.km])), [plan]);
  /** Nearest first, then whoever shares no area. */
  const near = useMemo(() => shown.filter(b => km.has(b.id)).sort((a, b) => km.get(a.id)! - km.get(b.id)!), [shown, km]);
  const unplaced = useMemo(() => shown.filter(b => !km.has(b.id)), [shown, km]);

  const matched = view === 'matches' ? match.matches : null;
  const lit = useMemo(() => (matched ? new Set(matched.map(m => m.id)) : null), [matched]);
  const litNow = matched ? matched.filter(m => free.has(m.id)).length : 0;

  // The beam turns while somebody can see it, and rests under a finger, beside a raised card, and for whoever wants no motion.
  const onScreen = useOnScreen(), reduced = useReducedMotionSetting(), reader = useScreenReaderOn();
  const [active, setActive] = useState(AppState.currentState !== 'background');
  useEffect(() => { const changes = AppState.addEventListener('change', state => setActive(state === 'active')); return () => changes.remove(); }, []);
  const [touched, setTouched] = useState(false);
  const turning = onScreen && active && !reduced && !reader && !touched && !chosen && (!city || people.state === 'loading' || shown.length > 0);

  const scroller = useRef<ScrollView>(null), radarTop = useRef(0);
  const raise = (buddy: BuddyProfile, fromRadar: boolean) => {
    setChosen(old => (fromRadar && old?.id === buddy.id ? null : buddy));
    // The card covers the lower half of the page, so the radar moves up and the lit face stays in view.
    if (fromRadar) scroller.current?.scrollTo({ y: Math.max(0, radarTop.current - 6), animated: !reduced });
  };
  const lower = () => { setChosen(null); setFailure(null); };
  const show = (next: typeof view) => { lower(); setView(next); scroller.current?.scrollTo({ y: 0, animated: false }); };
  const startQuiz = () => { match.restart(); setNeedsCity(false); show('quiz'); };

  /** One step back: out of the card, the matches, the questions, and then the page. True when there was one here. */
  const stepBack = () => {
    if (chosen) lower();
    else if (view === 'matches') { match.restart(); show('radar'); }
    else if (view === 'quiz') { if (!match.stepBack()) show('radar'); }
    else return false;
    return true;
  };
  const latest = useRef(stepBack);
  latest.current = stepBack;
  useEffect(() => {
    if (!onScreen) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => latest.current());
    return () => back.remove();
  }, [onScreen]);
  const onBack = () => {
    if (stepBack()) return;
    if (router.canGoBack()) router.back(); else router.replace('/(tabs)/rab' as any);
  };

  const { run } = match;
  const onAnswer = (answer: string) => {
    const all = match.answer(answer);
    if (!all) { scroller.current?.scrollTo({ y: 0, animated: false }); return; }
    // A city is required to produce a real match — block completion and
    // surface the requirement instead of silently landing on an empty state.
    if (!city) { setNeedsCity(true); setPickerOpen(true); return; }
    show('matches');
    void run(all);
  };
  // The city was the only thing missing, or was changed under the matches: the five answers are kept and asked again.
  const answers = match.answers, waiting = useRef(false);
  waiting.current = answers.length === QUIZ_STEPS.length && (needsCity || view === 'matches');
  const asked = useRef(city);
  useEffect(() => {
    if (asked.current === city) return;
    asked.current = city;
    setChosen(null);
    if (!waiting.current || !city) return;
    setNeedsCity(false); setView('matches');
    void run(answers);
  }, [city, answers, run]);

  const seeAll = () => router.push({
    pathname: '/(rent-a-buddy)/search' as any,
    params: { ...(city ? { city } : {}), ...(lat != null && lng != null && !own ? { lat: String(lat), lng: String(lng) } : {}), mode: 'results' },
  });

  const matchedNote = !matched?.length || people.state !== 'ready' ? null
    : litNow === 0 ? 'None of them is free right now.' : litNow === matched.length ? 'All of them are free now.' : `${litNow} of them ${litNow === 1 ? 'is' : 'are'} free now.`;
  const ready = people.state === 'ready', nobody = ready && everybody.length === 0;
  const [lead, accent] = view === 'matches' ? ['Your', matched?.length === 1 ? 'match' : 'matches']
    : ready && !nobody ? [`${people.inAll && !service ? people.inAll : shown.length} free`, 'now']
      : nobody ? ['Nobody is free', 'now'] : ['Who’s free', 'now?'];
  // The count and "now" stand on one line, so that the radar begins high on the page. Longer words get two.
  const inline = lead!.length <= 9 && fontScale <= 1.35, big = Math.round(fitDisplay(inline ? [`${lead} ${accent}`] : [lead!, accent!], width - 48, 76, 36) / shrink);
  const whereIs = (id: string): string | null => {
    const away = km.get(id);
    if (away !== undefined && centre) return `Meeting area ${areaDistance(away)} ${AWAY[centre.kind]}`;
    return !free.has(id) ? null : people.areasUnread ? 'Their meeting area could not be loaded' : 'No meeting area shared';
  };
  const nothingFound = view === 'matches' && !match.matching && !matched?.length;
  const drawn = view !== 'quiz' && !nothingFound && people.state !== 'failed';
  const pick = (name: string) => setPicked({ city: name });

  return (
    <View style={s.page}>
      <FrontStatusBar style="light" />
      <View style={[s.bar, { paddingTop: insets.top + 8 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={({ pressed }) => [s.back, pressed && s.pressed]}>
          <ArrowLeft size={23} strokeWidth={2.2} color={brand.paper} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={city ? `Change city, ${city}` : 'Choose a city'} accessibilityHint="Opens the city picker" onPress={() => setPickerOpen(true)}
          style={({ pressed }) => [s.city, pressed && s.pressed]}>
          <MapPin size={18} strokeWidth={2.3} color={brand.ink} />
          <Text style={s.cityText} numberOfLines={1}>{city || 'Choose a city'}</Text>
          <ChevronDown size={17} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
      </View>
      <GlobalPlacePicker
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(chosenPlace: Place) => {
          setPickerOpen(false);
          setPicked({ city: chosenPlace.city ?? chosenPlace.name, lat: chosenPlace.lat ?? undefined, lng: chosenPlace.lng ?? undefined, own: chosenPlace.source === 'gps' });
        }}
        mode="city"
        title="Where do you need a Buddy?"
        usedFor="buddy_search"
      />

      <ScrollView ref={scroller} style={s.scroll} contentContainerStyle={{ paddingBottom: insets.bottom + (chosen ? 380 : 36) }} showsVerticalScrollIndicator={false}>
        <View style={s.column} onLayout={widthOf(setWidth)}>
          {view === 'quiz' && (
            <MatchQuestions step={match.step} city={city} needsCity={needsCity} onCity={() => setPickerOpen(true)} onAnswer={onAnswer} />
          )}

          {view !== 'quiz' && !nothingFound && (
            <View style={s.head}>
              <TiltHeading key={`${view}${lead}`} lead={lead} accent={accent!} inline={inline} size={big} color={brand.paper} />
              {!city ? <Text style={s.say}>Choose a city, and the radar shows the Buddies who are free there.</Text>
                : nobody ? <Text style={s.say}>{`No Buddy in ${city} is free right now. The radar looks again every minute.`}</Text>
                  : people.state === 'loading' ? <Text style={s.say}>{`Looking around ${city}…`}</Text>
                    : ready ? <Text style={s.say}>The radar shows meeting areas they chose, not where they are right now.</Text> : null}
            </View>
          )}

          {people.state === 'failed' && view === 'radar' && (
            <View style={s.failed}>
              {people.refusal ? <RabGateRefusalState compact refusal={people.refusal} onRetry={people.again} testID="radar-gate" /> : (
                <>
                  <Text accessibilityRole="alert" style={s.failedText}>{people.error}</Text>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [s.main, pressed && s.pressed]} onPress={people.again}>
                    <RefreshCw size={20} strokeWidth={2.4} color={brand.ink} />
                    <Text style={s.mainText}>Try again</Text>
                  </Pressable>
                </>
              )}
            </View>
          )}

          {drawn && (
            <View onLayout={event => { radarTop.current = event.nativeEvent.layout.y; }}>
              <BuddyRadar width={width} size={size} centre={centre} plan={plan} buddies={shown} turning={turning} lit={lit} chosen={chosen?.id ?? null}
                onChoose={id => { const buddy = shown.find(b => b.id === id); if (buddy) raise(buddy, true); }} onTouch={setTouched} />
              {centre && km.size > 0 && (
                <View style={s.legend}>
                  <MapPin size={15} strokeWidth={2.3} color={brand.accent} />
                  <Text style={s.legendText}>{FROM[centre.kind](city)}</Text>
                </View>
              )}
            </View>
          )}

          {!city && view === 'radar' && (
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.main, s.first, pressed && s.pressed]} onPress={() => setPickerOpen(true)}>
              <MapPin size={21} strokeWidth={2.3} color={brand.ink} />
              <Text style={s.mainText}>Choose a city</Text>
            </Pressable>
          )}

          {view === 'radar' && (!city || nobody) && (
            <FreeCities key={city} title={city ? 'Free now elsewhere' : 'Free right now in'} except={city} seen={seen} onPick={pick} />
          )}

          {view !== 'quiz' && people.stale && (
            <View style={s.note} testID="stale-note">
              <Text accessibilityRole="alert" style={s.noteText}>Could not refresh. What you see may be out of date.</Text>
              <Pressable accessibilityRole="button" onPress={people.again} style={({ pressed }) => [s.noteBtn, pressed && s.pressed]}><Text style={s.noteLink}>Try again</Text></Pressable>
            </View>
          )}

          {view === 'matches' && (
            <View style={s.outcome}>
              <MatchOutcome match={match} city={city} note={matchedNote} free={free} chosen={chosen?.id ?? null} onOpen={buddy => raise(buddy, false)} onCity={() => setPickerOpen(true)} onBrowse={seeAll} />
              {!match.matching && !match.refusal && (
                <AppointmentRow city={city} tripId={params.tripId} bookingDate={params.bookingDate} party={partyOf(match.answers)} />
              )}
              {!match.matching && (
                <View style={s.after}>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [s.second, pressed && s.pressed]} onPress={startQuiz}><Text style={s.secondText}>Answer again</Text></Pressable>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [s.second, pressed && s.pressed]} onPress={() => { match.restart(); show('radar'); }}><Text style={s.secondText}>Show everyone</Text></Pressable>
                </View>
              )}
            </View>
          )}

          {(view === 'quiz' || nothingFound) && ready && km.size > 0 && (
            // The radar the questions lead to waits under them, and stays there when they find nobody. It cannot be pressed here.
            <View pointerEvents="none" style={s.peek}>
              <BuddyRadar map={false} width={width} size={size} centre={centre} plan={plan} buddies={shown} turning={turning} lit={null} chosen={null} onChoose={() => {}} onTouch={() => {}} />
            </View>
          )}

          {view === 'radar' && ready && !nobody && (
            <>
              <View style={s.chips}><ServiceChips dark all="Everyone" value={service} onChange={next => { lower(); setService(next); }} /></View>
              <Pressable accessibilityRole="button" accessibilityLabel="Narrow it down" accessibilityHint="Five questions, then the ones who fit light up" style={({ pressed }) => [s.main, pressed && s.pressed]} onPress={startQuiz}>
                <ListChecks size={22} strokeWidth={2.3} color={brand.ink} />
                <Text style={s.mainText}>Narrow it down</Text>
              </Pressable>
              {people.areasUnread && unplaced.length > 0 && (
                <View style={s.note}>
                  <Text accessibilityRole="alert" style={s.noteText}>Meeting areas could not be loaded, so the radar cannot place everyone.</Text>
                  <Pressable accessibilityRole="button" onPress={people.again} style={({ pressed }) => [s.noteBtn, pressed && s.pressed]}><Text style={s.noteLink}>Try again</Text></Pressable>
                </View>
              )}
              {service && shown.length === 0 && <Text style={s.empty}>{`Nobody who is free now offers ${buddyServiceName(service)}.`}</Text>}
              <People title="Nearest first" buddies={near} chosen={chosen?.id ?? null} end={id => areaDistance(km.get(id)!)} onOpen={buddy => raise(buddy, false)} />
              <People title={people.areasUnread ? 'Free now' : 'Free now, no area shared'} buddies={unplaced} chosen={chosen?.id ?? null} onOpen={buddy => raise(buddy, false)} />
              {people.inAll ? <Text style={s.empty}>{`${people.buddies.length} of ${people.inAll} are shown here.`}</Text> : null}
            </>
          )}
          {view === 'radar' && people.state === 'loading' && !!city && <View style={s.loading}><BuddyRowSkeleton dark /></View>}

          {view === 'radar' && !!city && people.state !== 'loading' && (
            <Pressable accessibilityRole="button" style={({ pressed }) => [nobody ? s.main : s.all, pressed && s.pressed]} onPress={seeAll}>
              <Text style={nobody ? s.mainText : s.allText}>See all Buddies</Text>
              <ArrowRight size={20} strokeWidth={2.4} color={nobody ? brand.ink : brand.paper} />
            </Pressable>
          )}
        </View>
      </ScrollView>

      {chosen && (
        <BuddyPass key={chosen.id} buddy={chosen} free={free.has(chosen.id)} where={whereIs(chosen.id)} reduced={reduced} bottom={insets.bottom + 12} onClose={lower}
          failure={failure?.id === chosen.id ? failure.message : null}
          onDismiss={() => { setHidden(old => new Set(old).add(chosen.id)); lower(); }}
          onRestore={message => { setHidden(old => { const next = new Set(old); next.delete(chosen.id); return next; }); setChosen(chosen); setFailure({ id: chosen.id, message }); }} />
      )}
    </View>
  );
}

function People({ title, buddies, chosen, end, onOpen }: { title: string; buddies: BuddyProfile[]; chosen: string | null; end?: (id: string) => string; onOpen: (buddy: BuddyProfile) => void }) {
  if (!buddies.length) return null;
  return (
    <View style={s.people}>
      <Text accessibilityRole="header" style={s.peopleTitle}>{title}</Text>
      {buddies.map(b => (
        <BuddyRow key={b.id} id={b.id} buddy={b} avatarUrl={b.coverPhotoUrl} dark free chosen={chosen === b.id} line={b.tagline ?? b.bio} end={end?.(b.id)} onPress={() => onOpen(b)} />
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.ink },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingBottom: 8, width: '100%', maxWidth: 720, alignSelf: 'center' },
  back: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: '#26262B' },
  city: { minHeight: 48, flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 24, paddingHorizontal: 18, backgroundColor: brand.paper },
  cityText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  scroll: { flex: 1 },
  column: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  head: { paddingHorizontal: 22, paddingTop: 10 },
  say: { fontSize: 16, lineHeight: 22, fontWeight: '500', letterSpacing: -0.3, color: brand.onInk, paddingTop: 2, paddingBottom: 6, maxWidth: 440 },
  legend: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 20, paddingTop: 4 },
  legendText: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk, flexShrink: 1 },
  chips: { paddingTop: 20 },
  main: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 11, minHeight: 60, borderRadius: 30, marginHorizontal: 16, marginTop: 14, paddingHorizontal: 24, paddingVertical: 15, backgroundColor: brand.orange },
  first: { marginTop: 16, marginBottom: 6 },
  peek: { marginTop: 40, opacity: 0.6 },
  mainText: { ...voice.button, fontSize: 18, lineHeight: 23, fontWeight: '800', color: brand.ink, flexShrink: 1 },
  failed: { paddingHorizontal: 6, paddingTop: 14, gap: 6 },
  failedText: { ...voice.card, color: brand.paper, paddingHorizontal: 16 },
  note: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginHorizontal: 16, marginTop: 18, borderRadius: corner.tile, paddingLeft: 18, paddingRight: 8, paddingVertical: 8, backgroundColor: '#26262B' },
  noteText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.25, color: brand.paper, flexGrow: 1, flexShrink: 1, flexBasis: 170 },
  noteBtn: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 16, backgroundColor: brand.paper },
  noteLink: { ...voice.button, fontSize: 15, color: brand.ink },
  outcome: { paddingTop: 20 },
  after: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingTop: 10 },
  second: { flexGrow: 1, minHeight: 54, alignItems: 'center', justifyContent: 'center', borderRadius: 27, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: '#26262B' },
  secondText: { ...voice.button, color: brand.paper },
  people: { paddingHorizontal: 8, paddingTop: 30 },
  peopleTitle: { ...voice.section, color: brand.paper, paddingHorizontal: 12, paddingBottom: 6 },
  empty: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.3, color: brand.onInk, paddingHorizontal: 20, paddingTop: 22 },
  loading: { paddingHorizontal: 8, paddingTop: 24 },
  all: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 58, borderRadius: 29, marginHorizontal: 16, marginTop: 22, paddingHorizontal: 22, paddingVertical: 14, backgroundColor: '#26262B' },
  allText: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
});
