import React, { useState, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import {
  Platform,
  View, Text, Pressable, StyleSheet, useWindowDimensions,
  ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft, ArrowUpRight, Search, MapPin, Users, ChevronRight,
  ChevronDown, Bookmark, Clock3, RefreshCw, Radar, Bell, CalendarDays, SlidersHorizontal,
} from 'lucide-react-native';
import { avatar, dot } from '../../src/theme/tokens';
import { brand, corner, displayText, fitDisplay, voice } from '../../src/theme/brand';
import { aboveBar } from '../../src/components/rentabuddy/BookingKit.tsx';
import { spokenValue } from '../../src/lib/spokenValue';
import { CityPhoto } from '../../src/components/ui/CityPhoto';
import { TicketTear } from '../../src/components/ui/Ticket';
import { TiltHeading } from '../../src/components/ui/TiltHeading';
import { RumaziMark } from '../../src/components/ui/RumaziMark';
import { BuddyCover, WordShade } from '../../src/components/rentBuddy/BuddyCover'; import { PhotoScroll } from '../../src/components/ui/DarkPage';
import { PlanBento } from '../../src/components/rentBuddy/PlanBento';
import { SafetyPanel } from '../../src/components/rentBuddy/SafetyPanel';
import { cityPhotoUri } from '../../src/lib/visuals/cityPhotos';
import { LIVE } from '../../src/components/rentBuddy/BuddyPortrait';
import { BuddyWall, BuddyWallSkeleton } from '../../src/components/rentBuddy/BuddyWall';
import { ServiceChips } from '../../src/components/rentBuddy/ServiceChips';
import { usePeople } from '../../src/components/rentBuddy/usePeople';
import { RabGateRefusalState } from '../../src/components/rentabuddy/RabGateRefusalState';
import { getLaunchStatus, getAvailableNow, type BuddyCategory, type BuddyProfile, type LaunchStatusResponse } from '../../src/services/rentABuddy';
import { buddyServiceName } from '../../src/lib/buddyServices';
import { ResolvedLocationContext } from '../../src/context/locationContextValue';
import { useRefreshOnReturn } from '../../src/hooks/useRefreshOnReturn.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OfflineMeetingCard } from '../../src/components/rentBuddy/OfflineMeetingCard';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { afterWindowReturns } from '../../src/hooks/androidWindowReturn.ts';
import { useIsOnScreen } from '../../src/hooks/useIsOnScreen.ts';
import { holdAnnouncements, holdForWindowReturn } from '../../src/components/interaction/menuAnnouncements.ts';
import { moveAccessibilityFocusTo } from '../../src/platform/input-assistance/components/a11yFocus.ts';
import type { Place } from '../../src/lib/location/placeTypes';
import { widthOf } from '../../src/components/rentBuddy/widthOf';
import { webName, webState } from '../../src/lib/spokenOnWeb.ts';

/** What happens, in order. Only what the service already promises elsewhere on this page. */
const STEPS = [
  { title: 'Pick your city', text: 'Choose where you need a local.' },
  { title: 'Choose your Buddy', text: 'Compare languages, reviews and prices.' },
  { title: 'Meet in public', text: 'Meetups start in a public place.' },
] as const;

// ── City availability banner ──────────────────────────────────────────────────

/**
 * Receives launch-status data from the parent — the parent owns the fetch so
 * the same result can drive both the banner text and the suggested-city
 * buddies strip without two separate network calls.
 */
function CityAvailabilityBanner({
  city,
  info,
  loading,
}: {
  city: string;
  info: LaunchStatusResponse | null;
  loading: boolean;
}) {
  if (city.trim().length <= 2) return null;
  if (loading) return (
    <View style={bannerStyles.banner}>
      <ActivityIndicator size="small" color={brand.accent} />
      <Text style={bannerStyles.message}>Checking availability…</Text>
    </View>
  );
  if (!info) return null;

  const isLive      = info.status === 'public_mvp';
  const isBeta      = info.status === 'beta_testing';
  const isPaused    = info.status === 'paused' || info.status === 'suspended';
  const isWaitlist  = info.status === 'waitlist_only' || info.status === 'buddy_applications_open' || info.status === 'internal_testing';

  // `isLive` only means the city has been rolled out to public MVP — it does
  // NOT mean a buddy is online right now. Previously this rendered a green
  // "live" success banner regardless of real availability, which then sat
  // directly above (or, worse, on top of) the "Available Now" section's own
  // "no buddies right now" empty state — two contradictory claims about the
  // same city on the same screen. Fold real availability into THIS banner so
  // there is exactly one message about the city, and it can never lie.
  //
  // Use `info.availableNowCount` (the authoritative count from the launch-status
  // endpoint) rather than deriving it from the sliced Available Now list.  The
  // list is capped at 6 items; for a city with 7+ online buddies the list
  // length would diverge from the true count, and any future display of the
  // number would be wrong.
  const hasNoBuddiesRightNow = isLive && info.availableNowCount === 0;

  let effectiveMessage: string;
  if (hasNoBuddiesRightNow) {
    if (info.suggestedCity) {
      effectiveMessage = `No Buddies in ${city} right now. Some are available in ${info.suggestedCity} below.`;
    } else {
      effectiveMessage = `Rent a Buddy is live in ${city}, but no buddies are online right now. Check back soon.`;
    }
  } else {
    effectiveMessage = info.message;
  }

  // The dot carries the state of the city: waiting, open or stopped. The words beside it say the same.
  const stateColor = hasNoBuddiesRightNow || isWaitlist ? '#F5B544'
    : isLive ? '#3DDC97'
    : isPaused ? brand.accent
    : brand.paper;

  return (
    <View style={bannerStyles.banner}>
      <View style={[bannerStyles.dot, { backgroundColor: stateColor }]} />
      <Text style={bannerStyles.message}>{effectiveMessage}</Text>
      {info.waitlistOpen && !isLive && !isBeta && (
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [bannerStyles.pill, pressed && styles.pressed]}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/waitlist' as any, params: { city } })}
        >
          <Bell size={17} strokeWidth={2.2} color={brand.ink} />
          <Text style={bannerStyles.pillText}>Join waitlist</Text>
        </Pressable>
      )}
      {isBeta && (
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [bannerStyles.pill, pressed && styles.pressed]}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/waitlist' as any, params: { city } })}
        >
          <Text style={bannerStyles.pillText}>Request beta access</Text>
        </Pressable>
      )}
    </View>
  );
}

const bannerStyles = StyleSheet.create({
  banner: {
    flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginHorizontal: 16, marginTop: 12,
    paddingHorizontal: 18, paddingVertical: 16, borderRadius: corner.ticket, backgroundColor: brand.ink,
  },
  dot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2 },
  message: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.paper, flexBasis: 170, flexGrow: 1, flexShrink: 1 },
  pill: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 7, paddingHorizontal: 18, paddingVertical: 10, borderRadius: 22, backgroundColor: brand.paper },
  pillText: { ...voice.button, fontSize: 15, color: brand.ink, flexShrink: 1 },
});

// ── Main landing screen ───────────────────────────────────────────────────────

export default function RentABuddyLanding({ tabBottomInset }: { tabBottomInset?: number } = {}) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height, fontScale } = useWindowDimensions();
  // The column is narrower than the window on a desktop, where the sidebar stands beside it.
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const shrink = Math.max(1, Math.min(fontScale, 1.35));
  const roomy = width / fontScale > 560;
  // "Introductions" stays one word beside the stub of its ticket.
  const ticketSize = fitDisplay(['Introductions'], ((roomy ? (width - 42) / 2 : width - 32) - 116) / fontScale, 27, 17);
  const ticketName = [styles.ticketName, { fontSize: ticketSize, lineHeight: Math.ceil(ticketSize * 1.15) }];
  // Between the back button and the bookmark there is no room for the word on a narrow phone or in large text.
  const wordless = (width - (tabBottomInset === undefined ? 52 : 0)) / fontScale < 300;
  // The city the app already knows, until another one is picked here. Null outside the provider.
  const here = useContext(ResolvedLocationContext)?.place.city?.trim() ?? '';
  const [picked, setPicked] = useState<{ city: string; coords: { lat: number; lng: number } | null; own: boolean } | null>(null);
  const city = picked?.city ?? here;
  const cityCoords = picked?.coords ?? null;
  const [cityPickerOpen, setCityPickerOpen] = useState(false);
  const [everywhere, setEverywhere] = useState(false);
  const [service, setService] = useState<BuddyCategory | undefined>(undefined);
  const [availableError, setAvailableError] = useState(false);
  const [checkAgain, setCheckAgain] = useState(0);
  const [availableNow, setAvailableNow] = useState<BuddyProfile[]>([]);
  const [availableNowCity, setAvailableNowCity] = useState<string | null>(null);

  // Launch-status fetch is owned by the parent so both the city banner and
  // the suggested-city buddies strip can share the same API result without
  // a second network call.
  const [launchInfo, setLaunchInfo] = useState<LaunchStatusResponse | null>(null);
  const [launchInfoLoading, setLaunchInfoLoading] = useState(false);

  // When the viewer's city is live but has zero available buddies, the API
  // returns a suggestedCity — the public_mvp city with the most real
  // availability. We fetch and surface those buddies with an honest label.
  const [suggestedCityBuddies, setSuggestedCityBuddies] = useState<BuddyProfile[]>([]);
  const [suggestedCity, setSuggestedCity] = useState<string | null>(null);

  // Available-now buddies for the chosen city. This list is the only thing that says who is free.
  const availableRequest = useRef(0);
  const readAvailable = useCallback((quiet: boolean) => {
    const request = ++availableRequest.current;
    if (!quiet) {
      setAvailableNow([]);
      setAvailableNowCity(null);
      setAvailableError(false);
    }
    if (!city.trim()) return;
    getAvailableNow(city).then(res => {
      if (request !== availableRequest.current) return;
      if (res.ok) {
        setAvailableNow(res.data.buddies);
        setAvailableNowCity(city);
        setAvailableError(false);
      } else if (!quiet) setAvailableError(true);
    }).catch(() => { if (request === availableRequest.current && !quiet) setAvailableError(true); });
  }, [city]);
  useEffect(() => {
    readAvailable(false);
    return () => { availableRequest.current += 1; };
  }, [readAvailable, checkAgain]);
  // Who is free changes while the app is away. It sends no position.
  useRefreshOnReturn(useCallback(() => readAvailable(true), [readAvailable]), false);

  // Launch-status (debounced) — drives both the city banner and suggestedCity.
  useEffect(() => {
    setLaunchInfo(null);
    setLaunchInfoLoading(false);
    if (city.trim().length <= 2) {
      setSuggestedCity(null);
      setSuggestedCityBuddies([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLaunchInfoLoading(true);
      const r = await getLaunchStatus(city.trim());
      if (cancelled) return;
      setLaunchInfoLoading(false);
      setLaunchInfo(r.ok ? r.data : null);
    }, 700);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [city]);

  // When we have a suggestedCity and the viewer's city has no one available,
  // fetch that city's available buddies.  Clear whenever local buddies appear
  // or the city changes.
  useEffect(() => {
    const sc = launchInfo?.suggestedCity ?? null;
    const noLocalBuddies = availableNowCity === city && availableNow.length === 0;
    if (!sc || !noLocalBuddies) {
      setSuggestedCity(null);
      setSuggestedCityBuddies([]);
      return;
    }
    let cancelled = false;
    getAvailableNow(sc).then(res => {
      if (cancelled) return;
      if (res.ok && res.data.buddies.length > 0) {
        setSuggestedCity(sc);
        setSuggestedCityBuddies(res.data.buddies.slice(0, 6));
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [launchInfo?.suggestedCity, availableNow.length, availableNowCity, city]);

  // All the people: of the city, or of every city where there is none, or where the city has nobody.
  const cityPeople = usePeople(city ? city : null, service);
  const nobodyHere = !!city && cityPeople.state === 'ready' && cityPeople.buddies.length === 0 && availableNow.length === 0 && !service;
  const showAll = !city || everywhere || nobodyHere;
  const allPeople = usePeople(showAll ? '' : null, service);
  const [freeAnywhere, setFreeAnywhere] = useState<BuddyProfile[]>([]);
  useEffect(() => {
    if (!showAll) return;
    let cancelled = false;
    // Without this answer nobody is marked as free, which is no claim about anybody.
    getAvailableNow().then(res => { if (!cancelled && res.ok) setFreeAnywhere(res.data.buddies); }).catch(() => {});
    return () => { cancelled = true; };
  }, [showAll]);

  const people = everywhere || !city ? allPeople : cityPeople;
  const freeNow = everywhere || !city ? freeAnywhere : availableNow;
  const count = people.state === 'ready' ? Math.max(people.total, freeNow.filter(b => !service || b.categories.includes(service)).length) : 0;

  const placeParams = {
    ...(city ? { city } : {}),
    ...(cityCoords ? { lat: String(cityCoords.lat), lng: String(cityCoords.lng) } : {}),
  };
  const showResults = () => router.push({
    pathname: '/(rent-a-buddy)/search' as any, params: { ...placeParams, mode: 'results' },
  });
  // The point that came with the choice is the middle of the city. After "Use my current location" it is the person, and
  // their position does not go into an address.
  const openRadar = (extra = {}) => router.push({ pathname: '/(rent-a-buddy)/radar' as any, params: { ...(picked?.own ? { city } : placeParams), ...extra } });
  const joinWaitlist = () => router.push({ pathname: '/(rent-a-buddy)/waitlist' as any, params: { city } });

  // Blocking a Buddy replaces their profile with this screen as its sheet closes. iOS moves
  // the cursor to a new screen itself; Android leaves it on an unnamed view.
  const { afterBlock } = useLocalSearchParams<{ afterBlock?: string }>();
  const back = useRef<View>(null);
  const savedRow = useRef<View>(null);
  const onScreen = useIsOnScreen();
  useEffect(() => {
    if (Platform.OS !== 'android' || !afterBlock) return;
    return afterWindowReturns(() => {
      if (!onScreen()) return;
      holdAnnouncements();
      moveAccessibilityFocusTo(back.current);
    }, holdForWindowReturn);
  }, [afterBlock, onScreen]);

  return (
    <PhotoScroll keyboardShouldPersistTaps="handled"
      style={[styles.page, aboveBar(tabBottomInset ?? 0)]}
      contentContainerStyle={{ paddingBottom: tabBottomInset ?? (40 + insets.bottom) }}
      showsVerticalScrollIndicator={false}
    >
      <BuddyCover city={city} scene="friends" lead="Rent a" accent="Buddy" foot={30}
        style={[styles.hero, { minHeight: Math.max(440, Math.min(560, height * 0.6)) }]}
        top={
          <View style={{ paddingTop: insets.top + 8 }}>
            <View style={styles.toolbar} onLayout={widthOf(setWidth)}>
              {tabBottomInset === undefined ? (
                <Pressable ref={back} accessibilityRole="button" accessibilityLabel="Back"
                  onPress={() => router.canGoBack() ? router.back() : router.push('/(tabs)/' as any)}
                  style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
                  <ArrowLeft size={23} strokeWidth={2.2} color={brand.paper} />
                </Pressable>
              ) : <RumaziMark size={34} inverse />}
              <View style={styles.tools}>
                <Pressable accessibilityRole="button" accessibilityLabel="My bookings"
                  style={({ pressed }) => [wordless ? styles.action : styles.bookings, pressed && styles.pressed]}
                  onPress={() => router.push('/(rent-a-buddy)/my-bookings' as any)}>
                  <CalendarDays size={20} strokeWidth={2.2} color={brand.paper} />
                  {!wordless && <Text style={styles.bookingsText}>My bookings</Text>}
                </Pressable>
                <Pressable ref={savedRow} accessibilityRole="button" accessibilityLabel="Saved Buddies"
                  style={({ pressed }) => [styles.action, pressed && styles.pressed]}
                  onPress={() => router.push('/(rent-a-buddy)/saved' as any)}>
                  <Bookmark size={21} strokeWidth={2.2} color={brand.paper} />
                </Pressable>
              </View>
            </View>
            <View style={styles.saved}><OfflineMeetingCard /></View>
          </View>
        }
      >
        <Text style={styles.promise}>{city ? `A local who shows you ${city}.` : 'A local who shows you their city.'}</Text>
        <View style={styles.searchBox}>
          <Pressable accessibilityRole="button" accessibilityLabel={city ? `${city}, change city` : 'Search a city or destination'} accessibilityHint="Opens the city picker"
            style={({ pressed }) => [styles.destination, pressed && styles.pressed]}
            onPress={() => setCityPickerOpen(true)}>
            {city ? <MapPin size={20} strokeWidth={2.3} color={brand.ink} /> : null}
            <Text style={[styles.searchInput, !!city && styles.chosen]} numberOfLines={2}>
              {city || 'Search a city or destination'}
            </Text>
            {city
              ? <ChevronDown size={18} strokeWidth={2.4} color={brand.ink} />
              : <View style={styles.searchMark}><Search size={22} strokeWidth={2.4} color={brand.ink} /></View>}
          </Pressable>
          {city.trim().length > 0 && (
            <Pressable accessibilityRole="button" accessibilityHint="Shows all Buddies in this city"
              style={({ pressed }) => [styles.searchBtn, pressed && styles.pressed]} onPress={showResults}>
              <Text style={styles.searchBtnText}>Go</Text>
            </Pressable>
          )}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Match Me" accessibilityHint="Opens the radar of Buddies who are free now"
          style={({ pressed }) => [styles.matchBtn, pressed && styles.pressed]} onPress={() => openRadar()}>
          <Radar size={23} color={brand.ink} strokeWidth={2.3} />
          <Text style={styles.matchBtnText}>Match Me</Text>
        </Pressable>
      </BuddyCover>

      {/* Universal city picker — selections are canonical Places, not raw text */}
      <GlobalPlacePicker
        visible={cityPickerOpen}
        onClose={() => setCityPickerOpen(false)}
        onSelect={(place: Place) => {
          setCityPickerOpen(false);
          setEverywhere(false);
          setPicked({ city: place.city ?? place.name, coords: place.lat != null && place.lng != null ? { lat: place.lat, lng: place.lng } : null, own: place.source === 'gps' });
        }}
        mode="city"
        title="Where do you need a Buddy?"
        usedFor="buddy_search"
      />

      {/* City availability banner — reads availableNowCount from the
          launch-status response directly so it is never capped by the 6-item
          slice applied to the Available Now list. */}
      <CityAvailabilityBanner
        city={city}
        info={launchInfo}
        loading={launchInfoLoading}
      />

      <PeopleHead city={everywhere ? '' : city} total={count} size={Math.round(fitDisplay([city && !everywhere ? `in ${city}` : 'everywhere', '000 Buddies'], width - 40, 58, 32) / shrink)} />

      <View style={styles.scope}>
        {city ? (
          <View style={styles.scopeTrack}>
            {[false, true].map(all => (
              <Pressable key={String(all)} accessibilityRole="button" accessibilityState={{ selected: everywhere === all }} {...webState({ selected: everywhere === all })}
                style={({ pressed }) => [styles.scopeBtn, everywhere === all && styles.scopeOn, pressed && styles.pressed]} onPress={() => setEverywhere(all)}>
                <Text style={[styles.scopeText, everywhere === all && styles.onInk]} numberOfLines={1}>{all ? 'Everywhere' : city}</Text>
              </Pressable>
            ))}
          </View>
        ) : <Text style={styles.scopeHint}>Choose a city to see who is near you.</Text>}
        <Pressable accessibilityRole="button" accessibilityLabel="Sort and filter" style={({ pressed }) => [styles.filter, pressed && styles.pressed]}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/marketplace' as any, params: { ...(city && !everywhere ? { city } : {}), ...(service ? { category: service } : {}) } })}>
          <SlidersHorizontal size={19} strokeWidth={2.3} color={brand.ink} />
          <Text style={styles.filterText}>Filter</Text>
        </Pressable>
      </View>
      <ServiceChips value={service} onChange={setService} />

      {/* Who is free in the city, in one line: the live marks on the wall say who. */}
      {city !== '' && !everywhere && (
        availableError ? (
          <Pressable accessibilityRole="button" style={({ pressed }) => [styles.now, pressed && styles.pressed]} onPress={() => setCheckAgain(value => value + 1)}>
            <RefreshCw size={18} strokeWidth={2.4} color={brand.ink} />
            <Text style={styles.nowText}>Can’t check availability. Try again</Text>
          </Pressable>
        ) : availableNowCity === null ? (
          <View style={styles.now}><Text style={[styles.nowText, styles.nowQuiet]}>Checking who is free…</Text></View>
        ) : availableNow.length > 0 ? (
          <View style={styles.now}>
            <View style={styles.nowDot} />
            <Text style={styles.nowText}>{`${availableNow.length} free now`}</Text>
          </View>
        ) : !suggestedCity && (
          <View style={styles.now}>
            <View style={styles.nowIcon}><Clock3 size={18} strokeWidth={2.3} color={brand.ink} /></View>
            <Text style={styles.nowText}>{`No Buddies available right now in ${availableNowCity}. Check back soon.`}</Text>
          </View>
        )
      )}
      {(city === '' || everywhere) && <View style={styles.gap} />}

      {nobodyHere && !everywhere ? (
        <View style={styles.noCity}>
          <Text style={styles.noCityText}>No Buddies in {city} yet.</Text>
          <Pressable accessibilityRole="button" style={({ pressed }) => [styles.noCityBtn, pressed && styles.pressed]} onPress={joinWaitlist}>
            <Text style={styles.noCityLink}>Join the waitlist →</Text>
          </Pressable>
        </View>
      ) : (
        <PeopleList people={people} free={freeNow} service={service} place={everywhere ? '' : city} cities={everywhere || !city} fallback={savedRow} onEveryService={() => setService(undefined)} />
      )}

      {/* Nobody is free here: real buddies from the live city that has most of them, with an honest label so we never
          imply they are local to the viewer's city. */}
      {!everywhere && suggestedCityBuddies.length > 0 && suggestedCity ? (
        <View style={styles.elsewhere}>
          <View style={styles.suggestedCityLabel}>
            <MapPin size={20} strokeWidth={2.3} color={brand.ink} />
            <Text style={styles.suggestedCityLabelText}>
              {`No Buddies in ${city} right now. These are available in ${suggestedCity}.`}
            </Text>
          </View>
          <BuddyWall buddies={suggestedCityBuddies} free={new Set(suggestedCityBuddies.map(b => b.id))} fallback={savedRow} />
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.more, pressed && styles.pressed]}
            onPress={() => router.push({ pathname: '/(rent-a-buddy)/search' as any, params: { city: suggestedCity, mode: 'results' } })}
          >
            <Text style={styles.moreText}>{`See all Buddies in ${suggestedCity} →`}</Text>
          </Pressable>
        </View>
      ) : null}

      {nobodyHere && !everywhere && (
        <View style={styles.elsewhere}>
          <Text accessibilityRole="header" style={[styles.sectionTitle, styles.elsewhereTitle]}>Buddies everywhere</Text>
          <PeopleList people={allPeople} free={freeAnywhere} service={service} place="" cities fallback={savedRow} onEveryService={() => setService(undefined)} />
        </View>
      )}

      <View style={styles.plans}>
        <Text accessibilityRole="header" style={[displayText(Math.round(fitDisplay(['What’s the plan?'], width - 40, 46) / shrink)), styles.big]}>What’s the plan?</Text>
      </View>
      <PlanBento city={city}
        onPick={category => router.push({ pathname: '/(rent-a-buddy)/search' as any, params: { ...placeParams, category } })} />

      <CityPhoto scene="coffee" shade="hero" width={1000} height={1100} style={styles.match}>
        <View style={styles.matchWords}>
          <WordShade />
          <TiltHeading lead="Find your" accent="match" size={Math.round(fitDisplay(['Find your'], width - 80, 76) / shrink)} color={brand.paper} />
          <Text style={styles.matchText}>Answer five questions and see on the radar who fits your plans.</Text>
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.matchBtn, styles.quizBtn, pressed && styles.pressed]}
            onPress={() => openRadar({ quiz: '1' })}
          >
            <Text style={styles.matchBtnText}>Answer five questions</Text>
          </Pressable>
        </View>
      </CityPhoto>

      <View style={styles.how}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>How it works</Text>
        {STEPS.map((step, i) => (
          <View key={step.title} accessible accessibilityLabel={`${i + 1}. ${step.title}. ${step.text}`} style={[styles.step, { marginLeft: i * Math.min(26, width * 0.05) }]}>
            <Text style={[displayText(Math.round(92 / shrink)), styles.stepNumber]}>{i + 1}</Text>
            <View style={styles.stepWords}>
              <Text style={styles.stepTitle}>{step.title}</Text>
              <Text style={styles.stepText}>{step.text}</Text>
            </View>
          </View>
        ))}
      </View>

      <View style={styles.ahead}>
        <Text accessibilityRole="header" style={[styles.sectionTitle, styles.aheadTitle]}>Plan ahead</Text>
        <View style={[styles.tickets, roomy && styles.ticketsWide]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Find a Buddy between plans"
            style={({ pressed }) => [styles.ticket, styles.ticketOrange, roomy && styles.ticketHalf, pressed && styles.pressed]}
            onPress={() => router.push('/(rent-a-buddy)/marketplace-tools?mode=gaps' as any)}>
            <View style={styles.ticketBody}>
              <Clock3 size={26} strokeWidth={2.2} color={brand.ink} />
              <Text style={ticketName}>Between plans</Text>
              <Text style={styles.ticketText}>Find a Buddy for your free time.</Text>
            </View>
            <TicketTear vertical ground={brand.paper} line={brand.ink} />
            <View style={styles.stub}><ArrowUpRight size={30} strokeWidth={2.2} color={brand.ink} /></View>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Introductions in your next city"
            style={({ pressed }) => [styles.ticket, roomy && styles.ticketHalf, pressed && styles.pressed]}
            onPress={() => router.push('/(rent-a-buddy)/marketplace-tools?mode=introductions' as any)}>
            <View style={styles.ticketBody}>
              <Users size={26} strokeWidth={2.2} color={brand.accent} />
              <Text style={[ticketName, styles.onInk]}>Introductions</Text>
              <Text style={[styles.ticketText, styles.onInkQuiet]}>Meet a local in your next city.</Text>
            </View>
            <TicketTear vertical ground={brand.paper} line="#5A5A62" />
            <View style={styles.stub}><ArrowUpRight size={30} strokeWidth={2.2} color={brand.paper} /></View>
          </Pressable>
        </View>
      </View>

      <SafetyPanel />

      {/* Become a Buddy */}
      <CityPhoto {...(cityPhotoUri(city) ? { city } : { scene: 'friends' as const })} width={1000} height={900} style={styles.become}>
        <Text accessibilityRole="header" style={[displayText(Math.round(fitDisplay(['Share your city'], width - 80, 50) / shrink)), styles.onInk]}>Share your city</Text>
        <Text style={styles.matchText}>Get paid to show travelers around your city.</Text>
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.becomeBtn, pressed && styles.pressed]} onPress={() => router.push('/(rent-a-buddy)/become' as any)}>
          <Text style={styles.matchBtnText}>Apply</Text>
          <ChevronRight size={19} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
      </CityPhoto>
    </PhotoScroll>
  );
}

/** How many there are, and where. The number is the server's own count. */
function PeopleHead({ city, total, size }: { city: string; total: number; size: number }) {
  const count = total ? `${total} ${total === 1 ? 'Buddy' : 'Buddies'}` : 'Buddies', where = city ? `in ${city}` : 'everywhere';
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={`${count} ${where}`} style={styles.peopleHead}>
      <Text style={[displayText(size), styles.big]}>{count}</Text>
      <Text style={[displayText(size), styles.big]}>{where}</Text>
    </View>
  );
}

/** The people of one list: free ones first, then the rest in the order of the server, as many as were asked for. */
function PeopleList({ people, free, service, place, cities, fallback, onEveryService }: {
  people: ReturnType<typeof usePeople>;
  free: BuddyProfile[];
  service: BuddyCategory | undefined;
  /** The city, or nothing for all of them. */
  place: string;
  cities: boolean;
  fallback: React.RefObject<View | null>;
  onEveryService: () => void;
}) {
  const freeIds = useMemo(() => new Set(free.map(b => b.id)), [free]);
  const all = useMemo(() => {
    const first = free.filter(b => !service || b.categories.includes(service));
    // The profile of the list carries more than the one of the free ones (their identity check, for one).
    const listed = new Map(people.buddies.map(b => [b.id, b]));
    return [...first.map(b => listed.get(b.id) ?? b), ...people.buddies.filter(b => !freeIds.has(b.id))];
  }, [people.buddies, free, freeIds, service]);

  // The free ones are known first, and need not wait for the rest.
  if (people.state === 'idle' || people.state === 'loading') {
    return all.length > 0 ? <BuddyWall buddies={all} free={freeIds} cities={cities} fallback={fallback} /> : <View accessible accessibilityLabel="Loading Buddies…"><BuddyWallSkeleton /></View>;
  }
  if (people.state === 'refused' && people.refusal) {
    return <View style={styles.refused}><RabGateRefusalState compact refusal={people.refusal} onRetry={people.again} testID="buddies-gate" /></View>;
  }
  if (people.state !== 'ready') {
    return (
      <View style={styles.noCity}>
        <Text style={styles.noCityText}>{place ? `Buddies in ${place} could not be loaded.` : 'Buddies could not be loaded.'}</Text>
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.noCityBtn, pressed && styles.pressed]} onPress={people.again}><Text style={styles.noCityLink}>Try again</Text></Pressable>
      </View>
    );
  }
  if (all.length === 0) {
    return (
      <View style={[styles.noCity, styles.noService]}>
        <Text style={[styles.noCityText, styles.noServiceText]}>{service ? `Nobody${place ? ` in ${place}` : ''} offers ${buddyServiceName(service)} yet.` : 'No Buddies yet.'}</Text>
        {service && (
          <Pressable accessibilityRole="button" style={({ pressed }) => [styles.noCityBtn, pressed && styles.pressed]} onPress={onEveryService}>
            <Text style={styles.noCityLink}>Show everyone</Text>
          </Pressable>
        )}
      </View>
    );
  }
  return (
    <>
      <BuddyWall buddies={all} free={freeIds} cities={cities} fallback={fallback} />
      {people.more !== 'none' && (
        <Pressable accessibilityRole="button" accessibilityLabel={people.more === 'unread' ? 'Try again' : 'Show more Buddies'} accessibilityValue={spokenValue(people.more === 'unread' ? 'More could not be loaded' : `${all.length} of ${Math.max(people.total, all.length)}`)} {...webName(people.more === 'unread' ? 'Try again' : 'Show more Buddies', people.more === 'unread' ? 'More could not be loaded' : `${all.length} of ${Math.max(people.total, all.length)}`)} accessibilityState={{ busy: people.more === 'loading' }} {...webState({ busy: people.more === 'loading' })}
          disabled={people.more === 'loading'} style={({ pressed }) => [styles.more, pressed && styles.pressed]} onPress={people.showMore}>
          <Text style={styles.moreText}>{people.more === 'loading' ? 'Loading…' : people.more === 'unread' ? 'More could not be loaded. Try again' : `Show more. ${all.length} of ${Math.max(people.total, all.length)}`}</Text>
        </Pressable>
      )}
    </>
  );
}

/** Behind a white icon on the photograph, however bright the sky is there. */
const ON_PHOTO = 'rgba(20,20,22,0.5)';

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  hero: { borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 18 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  action: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: ON_PHOTO },
  bookings: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 22, paddingLeft: 14, paddingRight: 17, backgroundColor: ON_PHOTO },
  bookingsText: { ...voice.button, fontSize: 15, color: brand.paper },
  saved: { paddingHorizontal: 18, paddingTop: 12 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },

  promise: { fontSize: 19, lineHeight: 25, fontWeight: '600', letterSpacing: -0.45, color: brand.paper },
  searchBox: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6, borderRadius: 34, minHeight: 68, padding: 7, backgroundColor: brand.paper },
  destination: { flex: 1, minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 9, paddingLeft: 17 },
  searchInput: { flex: 1, fontSize: 17, lineHeight: 21, fontWeight: '600', letterSpacing: -0.4, color: brand.ink },
  chosen: { flex: 0, flexShrink: 1, fontSize: 20, lineHeight: 24, fontWeight: '800', letterSpacing: -0.6 },
  searchMark: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, marginRight: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  searchBtn: { minHeight: 54, minWidth: 70, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20, borderRadius: 27, backgroundColor: brand.ink },
  searchBtnText: { ...voice.button, fontSize: 18, lineHeight: 23, fontWeight: '800', color: brand.paper },

  sectionTitle: { ...voice.section, color: brand.ink, flexShrink: 1 },
  peopleHead: { paddingHorizontal: 20, paddingTop: 34, paddingBottom: 18 },
  scope: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 16, paddingBottom: 10 },
  scopeTrack: { flexDirection: 'row', flexShrink: 1, borderRadius: 25, padding: 3, backgroundColor: brand.soft },
  scopeBtn: { minHeight: 44, flexShrink: 1, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 17, paddingVertical: 10 },
  scopeOn: { backgroundColor: brand.ink },
  scopeText: { ...voice.button, fontSize: 15, color: brand.ink },
  scopeHint: { fontSize: 15, lineHeight: 20, letterSpacing: -0.25, color: brand.secondary, flex: 1, paddingLeft: 4 },
  filter: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 25, paddingHorizontal: 16, backgroundColor: brand.tint },
  filterText: { ...voice.button, fontSize: 15, color: brand.ink },
  gap: { height: 16 },
  now: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 50, paddingHorizontal: 20, paddingVertical: 10 },
  nowDot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: LIVE },
  nowText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flexShrink: 1 },
  nowQuiet: { color: brand.secondary },
  more: { minHeight: 54, alignItems: 'center', justifyContent: 'center', marginHorizontal: 16, marginTop: 22, borderRadius: 27, paddingHorizontal: 22, paddingVertical: 14, backgroundColor: brand.ink },
  moreText: { ...voice.button, color: brand.paper, textAlign: 'center' },
  elsewhere: { paddingTop: 36 },
  elsewhereTitle: { paddingHorizontal: 20, paddingBottom: 14 },
  suggestedCityLabel: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 20, paddingBottom: 16 },
  suggestedCityLabelText: { ...voice.card, color: brand.ink, flex: 1 },
  refused: { paddingHorizontal: 16 },
  nowIcon: { width: 18, flexShrink: 0 },
  noCity: { gap: 16, alignItems: 'flex-start', marginHorizontal: 16, marginTop: 10, padding: 22, borderRadius: corner.card, backgroundColor: brand.ink },
  noCityText: { ...voice.card, color: brand.paper },
  noCityBtn: { minHeight: 50, justifyContent: 'center', borderRadius: 25, paddingHorizontal: 22, paddingVertical: 12, backgroundColor: brand.paper },
  noCityLink: { ...voice.button, color: brand.ink },
  noService: { backgroundColor: brand.tint },
  noServiceText: { color: brand.ink },

  plans: { paddingHorizontal: 20, paddingTop: 36, paddingBottom: 16 },
  big: { color: brand.ink },

  match: { marginHorizontal: 16, marginTop: 34, minHeight: 440, justifyContent: 'flex-end', paddingTop: 90, borderRadius: corner.card },
  matchWords: { gap: 12, padding: 24 },
  matchText: { fontSize: 17, lineHeight: 23, fontWeight: '500', letterSpacing: -0.35, color: brand.paper, maxWidth: 400 },
  matchBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, minHeight: 62,
    paddingHorizontal: 26, paddingVertical: 15, borderRadius: 31, backgroundColor: brand.orange,
  },
  quizBtn: { marginTop: 6, backgroundColor: brand.paper },
  matchBtnText: { ...voice.button, fontSize: 19, lineHeight: 24, fontWeight: '800', color: brand.ink, flexShrink: 1 },

  how: { paddingHorizontal: 20, paddingTop: 44, gap: 10 },
  step: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  stepNumber: { color: brand.orange, minWidth: 58 },
  stepWords: { flex: 1, minWidth: 0, gap: 2 },
  stepTitle: { ...voice.card, fontSize: 23, lineHeight: 27, letterSpacing: -0.7, color: brand.ink },
  stepText: { fontSize: 16, lineHeight: 22, letterSpacing: -0.25, color: brand.secondary },

  ahead: { paddingHorizontal: 16, paddingTop: 40, paddingBottom: 44, gap: 16 },
  aheadTitle: { paddingHorizontal: 4 },
  tickets: { gap: 10 },
  ticketsWide: { flexDirection: 'row' },
  ticket: { flexDirection: 'row', alignItems: 'stretch', minHeight: 148, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  ticketOrange: { backgroundColor: brand.orange },
  ticketHalf: { flex: 1 },
  ticketBody: { flex: 1, minWidth: 0, justifyContent: 'flex-end', paddingLeft: 20, paddingVertical: 19 },
  ticketName: { ...voice.section, color: brand.ink, marginTop: 20 },
  ticketText: { fontSize: 15, lineHeight: 20, fontWeight: '500', letterSpacing: -0.25, color: brand.ink, marginTop: 3 },
  onInk: { color: brand.paper },
  onInkQuiet: { color: brand.onInk },
  stub: { width: 74, alignItems: 'center', justifyContent: 'center', paddingRight: 6 },

  become: { marginHorizontal: 16, marginTop: 28, minHeight: 360, justifyContent: 'flex-end', alignItems: 'flex-start', gap: 10, padding: 24, paddingTop: 100, borderRadius: corner.card },
  becomeBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 54, marginTop: 6, paddingLeft: 26, paddingRight: 20, paddingVertical: 13, borderRadius: 27, backgroundColor: brand.paper },
});
