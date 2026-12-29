import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  Platform,
  View, Text, TextInput, Pressable, ScrollView, StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft, Search, MapPin, Users, Shield, ChevronRight,
  ChevronDown, ChevronUp, Star, Plane, ShoppingBag,
  Globe, Camera, Music, BookOpen, HelpCircle, AlertCircle, Bell, Calendar,
} from 'lucide-react-native';
import { color, space, radius, type as t, shadow, layout, avatar } from '../../src/theme/tokens';
import {
  TravelSectionHeader, HorizontalScrollStrip,
} from '../../src/components/primitives';
import { TiltWord } from '../../src/components/ui/TiltWord';
import { brand } from '../../src/theme/brand';
import { BuddyCard, BuddyCardSkeleton } from '../../src/components/BuddyCard'; import { MenuFocusScope } from '../../src/components/interaction/MenuFocusScope'; import { isTemporaryFailure } from '../../src/lib/refreshFailure';
import { searchBuddies, getLaunchStatus, getAvailableNow, type BuddyProfile, type LaunchStatusResponse } from '../../src/services/rentABuddy';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OfflineMeetingCard } from '../../src/components/rentBuddy/OfflineMeetingCard';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { afterWindowReturns } from '../../src/hooks/androidWindowReturn.ts';
import { useIsOnScreen } from '../../src/hooks/useIsOnScreen.ts';
import { holdAnnouncements, holdForWindowReturn } from '../../src/components/interaction/menuAnnouncements.ts';
import { moveAccessibilityFocusTo } from '../../src/platform/input-assistance/components/a11yFocus.ts';
import type { Place } from '../../src/lib/location/placeTypes';

const CATEGORIES = [
  { key: 'city', label: 'City Explorer', icon: MapPin, desc: 'Navigate like a local' },
  { key: 'nightlife', label: 'Nightlife Guide', icon: Music, desc: 'Safe & fun nights out' },
  { key: 'language', label: 'Language Bridge', icon: Globe, desc: 'Overcome language barriers' },
  { key: 'shopping', label: 'Shopping Helper', icon: ShoppingBag, desc: 'Find the best local deals' },
  { key: 'arrival', label: 'Airport Arrival', icon: Plane, desc: 'Smooth arrival support' },
  { key: 'content', label: 'Content Creator', icon: Camera, desc: 'Film & explore together' },
  { key: 'adventure', label: 'Group Adventures', icon: BookOpen, desc: 'Explore together as a group' },
  { key: 'other', label: 'Custom Request', icon: HelpCircle, desc: 'Build your own experience' },
] as const;

const SAFETY_ITEMS = [
  {
    q: 'How are Buddies verified?',
    a: 'All Buddies complete ID verification, a video call, and a background screening before being approved. Verified badges are reviewed every 6 months.',
  },
  {
    q: 'What is the Trust Score?',
    a: 'Trust Score combines verified identity, response time, booking completion rate, traveler reviews, and community standing into a single safety signal.',
  },
  {
    q: 'Are meetups always in public?',
    a: 'By default, all meetups start in public locations. Buddies suggest pre-approved public zones. You control where you go at all times.',
  },
  {
    q: 'What if something goes wrong?',
    a: 'Every booking includes in-app reporting to our safety team. In immediate danger, call the local emergency services first. Trusted Circle sharing lets a contact follow your meetup in real time.',
  },
];


function SafetyAccordion() {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <View style={acc.wrap}>
      <Text style={acc.heading}>Your Safety Comes First</Text>
      {SAFETY_ITEMS.map((item, i) => (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open === i }} key={i} style={acc.item} onPress={() => setOpen(open === i ? null : i)}>
          <View style={acc.row}>
            <Shield size={14} color={color.success} style={{ marginTop: 2 }} />
            <Text style={acc.q}>{item.q}</Text>
            {open === i ? <ChevronUp size={14} color={color.mute} /> : <ChevronDown size={14} color={color.mute} />}
          </View>
          {open === i && <Text style={acc.a}>{item.a}</Text>}
        </Pressable>
      ))}
    </View>
  );
}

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
    <View style={bannerStyles.loading}>
      <ActivityIndicator size="small" color={color.signal} />
      <Text style={bannerStyles.loadingText}>Checking availability…</Text>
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
      effectiveMessage = `No Buddies in ${city} right now — available in ${info.suggestedCity} below.`;
    } else {
      effectiveMessage = `Rent a Buddy is live in ${city} — no buddies are online right now. Check back soon.`;
    }
  } else {
    effectiveMessage = info.message;
  }

  const bannerColor = hasNoBuddiesRightNow ? '#F59E0B15'
    : isLive   ? '#10B98115'
    : isBeta   ? '#EC489915'
    : isPaused ? '#EF444415'
    : isWaitlist ? '#F59E0B15'
    : '#99999915';

  const borderColor = hasNoBuddiesRightNow ? '#F59E0B'
    : isLive   ? '#10B981'
    : isBeta   ? '#EC4899'
    : isPaused ? '#EF4444'
    : isWaitlist ? '#F59E0B'
    : '#999999';

  const textColor = hasNoBuddiesRightNow ? '#85460A'
    : isLive   ? '#096044'
    : isBeta   ? '#BE185D'
    : isPaused ? '#DC2626'
    : isWaitlist ? '#85460A'
    : '#6B7280';

  return (
    <View style={[bannerStyles.banner, { backgroundColor: bannerColor, borderColor }]}>
      <AlertCircle size={15} color={textColor} />
      <Text style={[bannerStyles.message, { color: textColor }]}>{effectiveMessage}</Text>
      {info.waitlistOpen && !isLive && !isBeta && (
        <Pressable accessibilityRole="button"
          style={[bannerStyles.pill, { borderColor }]}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/waitlist' as any, params: { city } })}
        >
          <Bell size={10} color={textColor} />
          <Text style={[bannerStyles.pillText, { color: textColor }]}>Join waitlist</Text>
        </Pressable>
      )}
      {isBeta && (
        <Pressable accessibilityRole="button"
          style={[bannerStyles.pill, { borderColor }]}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/waitlist' as any, params: { city } })}
        >
          <Text style={[bannerStyles.pillText, { color: textColor }]}>Request beta access</Text>
        </Pressable>
      )}
    </View>
  );
}

const bannerStyles = StyleSheet.create({
  loading: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginHorizontal: space.lg, marginTop: space.sm },
  loadingText: { ...t.small, color: color.mute },
  banner: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, marginHorizontal: space.lg, marginTop: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1, flexWrap: 'wrap' },
  message: { ...t.small, flex: 1, lineHeight: 18 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12, borderWidth: 1, backgroundColor: '#ffffff20', marginTop: 4 },
  pillText: { fontSize: 10, fontWeight: '700' },
});

// ── Main landing screen ───────────────────────────────────────────────────────

export default function RentABuddyLanding({ tabBottomInset }: { tabBottomInset?: number } = {}) {
  const insets = useSafeAreaInsets();
  const [city, setCity] = useState('');
  const [cityCoords, setCityCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [cityPickerOpen, setCityPickerOpen] = useState(false);
  const [topBuddies, setTopBuddies] = useState<BuddyProfile[]>([]);
  const [loadingTop, setLoadingTop] = useState(false);
  const [topUnread, setTopUnread] = useState(false);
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

  // Ignore a late response for the previous destination, even after a
  // second search has been started from a retry button.
  const topRequest = useRef(0);
  const loadTopBuddies = useCallback(async (searchCity: string) => {
    if (!searchCity.trim()) return;
    const request = ++topRequest.current;
    setLoadingTop(true);
    const res = await searchBuddies({ city: searchCity, perPage: 4 });
    if (request !== topRequest.current) return;
    setLoadingTop(false);
    setTopUnread(isTemporaryFailure(res)); // unread is not "none in this city"
    if (res.ok) setTopBuddies(res.data.buddies);
    else setTopBuddies([]);
  }, []);

  // Available-now buddies for the typed city.
  useEffect(() => {
    setAvailableNow([]);
    setAvailableNowCity(null);
    setAvailableError(false);
    if (!city.trim()) return;
    let cancelled = false;
    getAvailableNow(city).then(res => {
      if (cancelled) return;
      if (res.ok) {
        setAvailableNow(res.data.buddies.slice(0, 6));
        setAvailableNowCity(city);
      } else setAvailableError(true);
    }).catch(() => { if (!cancelled) setAvailableError(true); });
    return () => { cancelled = true; };
  }, [city, checkAgain]);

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

  useEffect(() => {
    if (city.trim().length > 2) {
      setTopBuddies([]);
      setLoadingTop(true);
      const timer = setTimeout(() => loadTopBuddies(city), 600);
      return () => { clearTimeout(timer); topRequest.current += 1; };
    } else {
      setTopBuddies([]);
    }
  }, [city, loadTopBuddies]);

  const placeParams = {
    ...(city ? { city } : {}),
    ...(cityCoords ? { lat: String(cityCoords.lat), lng: String(cityCoords.lng) } : {}),
  };
  const showResults = () => router.push({
    pathname: '/(rent-a-buddy)/search' as any, params: { ...placeParams, mode: 'results' },
  });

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
    <ScrollView keyboardShouldPersistTaps="handled"
      style={styles.page}
      contentContainerStyle={{ paddingBottom: tabBottomInset ?? (40 + insets.bottom) }}
      showsVerticalScrollIndicator={false}
    >
      {/* Back nav */}
      <View style={[styles.backRow, { paddingTop: insets.top + 8 }]}>
        {tabBottomInset === undefined && <Pressable ref={back} accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.canGoBack() ? router.back() : router.push('/(tabs)/' as any)} hitSlop={8} style={{ padding: 11 }}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>}
      </View>

      {/* Hero */}
      <View style={styles.hero}>
        <OfflineMeetingCard/>
        <View accessible accessibilityRole="header" accessibilityLabel="Rent a Buddy" style={styles.headline}>
          <Text style={styles.heroTitle}>Rent a</Text>
          <TiltWord style={[styles.heroTitle, styles.accent]}>Buddy</TiltWord>
        </View>
        <Text style={styles.heroSub}>Find a local for arrival help, a city walk, or your first night out.</Text>
        <View style={styles.searchBox}>
          <Pressable accessibilityRole="button" style={styles.destination} onPress={() => setCityPickerOpen(true)}>
            <Search size={19} color={brand.ink} />
            <Text
              style={[styles.searchInput, !city && { color: color.mute }]}
              numberOfLines={1}
            >
              {city || 'Enter city or destination…'}
            </Text>
          </Pressable>
          {city.trim().length > 0 && (
            <Pressable accessibilityRole="button"
              style={styles.searchBtn}
              onPress={showResults}
            >
              <Text style={styles.searchBtnText}>Go</Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* Universal city picker — selections are canonical Places, not raw text */}
      <GlobalPlacePicker
        visible={cityPickerOpen}
        onClose={() => setCityPickerOpen(false)}
        onSelect={(place: Place) => {
          setCityPickerOpen(false);
          setCity(place.city ?? place.name);
          setCityCoords(place.lat != null && place.lng != null ? { lat: place.lat, lng: place.lng } : null);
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

      {/* Available Now */}
      {city !== '' && <>
        <TravelSectionHeader title="Available Now" onAction={showResults} />
        {availableNow.length > 0 ? (
          // Local city has buddies online — show them directly.
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.md }}
          >
            <MenuFocusScope order={availableNow.map(b => b.id)} fallback={savedRow}>{availableNow.map(b => (
              <BuddyCard
                key={b.id}
                width={140}
                buddy={b}
                compact
                availableNow
                onBook={() => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: b.id } })}
              />
            ))}</MenuFocusScope>
          </ScrollView>
        ) : suggestedCityBuddies.length > 0 && suggestedCity ? (
          // Viewer's city is live but empty — show real buddies from the nearest
          // live city that has availability, with an honest label so we never
          // imply they are local to the viewer's city.
          <View>
            <View style={styles.suggestedCityLabel}>
              <MapPin size={13} color={color.mute} />
              <Text style={styles.suggestedCityLabelText}>
                {`No Buddies in ${city} right now — available in ${suggestedCity}`}
              </Text>
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.md }}
            >
              <MenuFocusScope order={suggestedCityBuddies.map(b => b.id)} fallback={savedRow}>{suggestedCityBuddies.map(b => (
                <BuddyCard
                  key={b.id}
                  width={140}
                  buddy={b}
                  compact
                  availableNow
                  onBook={() => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: b.id } })}
                />
              ))}</MenuFocusScope>
            </ScrollView>
            <Pressable accessibilityRole="button"
              style={{ paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: space.sm }}
              onPress={() => router.push({ pathname: '/(rent-a-buddy)/search' as any, params: { city: suggestedCity, mode: 'results' } })}
            >
              <Text style={styles.suggestedCityLink}>{`See all Buddies in ${suggestedCity} →`}</Text>
            </Pressable>
          </View>
        ) : (
          <View style={{ paddingHorizontal: 22, paddingVertical: space.sm }}>
            {availableError ? (
              <Pressable accessibilityRole="button" style={styles.retry} onPress={() => setCheckAgain(value => value + 1)}>
                <Text style={styles.noCityLink}>Can’t check availability. Try again</Text>
              </Pressable>
            ) : (
              <Text style={styles.noCityText}>
                {availableNowCity ? `No Buddies available right now in ${availableNowCity} — check back soon.` : 'Checking availability…'}
              </Text>
            )}
          </View>
        )}
      </>}

      {/* Match Me CTA */}
      <View style={styles.matchCard}>
        <View style={{ flexGrow: 1, flexBasis: 150 }}>
          <Text style={styles.matchTitle}>Find your match</Text>
          <Text style={styles.matchSub}>Five questions to find a local who fits your plans.</Text>
        </View>
        <Pressable accessibilityRole="button"
          style={styles.matchBtn}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/search' as any, params: { ...placeParams, mode: 'quiz' } })}
        >
          <Users size={16} color={brand.ink} />
          <Text style={styles.matchBtnText}>Match Me</Text>
        </Pressable>
      </View>

      <Pressable accessibilityRole="button" style={styles.savedRow} onPress={() => router.push('/(rent-a-buddy)/marketplace-tools?mode=gaps' as any)}>
        <Plane size={20} color={brand.ink} />
        <Text style={styles.savedRowText}>Find a Buddy between plans</Text>
        <ChevronRight size={16} color={color.mute} />
      </Pressable>
      <Pressable accessibilityRole="button" style={styles.savedRow} onPress={() => router.push('/(rent-a-buddy)/marketplace-tools?mode=introductions' as any)}>
        <Users size={20} color={brand.ink} />
        <Text style={styles.savedRowText}>Introductions in your next city</Text>
        <ChevronRight size={16} color={color.mute} />
      </Pressable>
      <Pressable accessibilityRole="button" style={styles.savedRow} onPress={() => router.push('/(rent-a-buddy)/my-bookings' as any)}>
        <Calendar size={20} color={brand.ink} />
        <Text style={styles.savedRowText}>My bookings</Text>
        <ChevronRight size={16} color={color.mute} />
      </Pressable>

      {/* Saved Buddies */}
      <Pressable
        ref={savedRow} accessibilityRole="button"
        style={styles.savedRow}
        onPress={() => router.push('/(rent-a-buddy)/saved' as any)}
      >
        <Star size={20} color={brand.ink} />
        <Text style={styles.savedRowText}>Saved Buddies</Text>
        <ChevronRight size={16} color={color.mute} />
      </Pressable>

      {/* Top Buddies in City */}
      {city.trim().length > 2 && (
        <>
          <TravelSectionHeader
            kicker="TOP RATED"
            title={`Top Buddies in ${city}`}
            onAction={showResults}
          />
          <View style={{ paddingHorizontal: space.lg }}>
            {loadingTop ? (
              <><BuddyCardSkeleton /><BuddyCardSkeleton /></>
            ) : topBuddies.length > 0 ? (
              <MenuFocusScope order={topBuddies.map(b => b.id)} fallback={savedRow}>{topBuddies.map(b => (
                <BuddyCard
                  key={b.id}
                  buddy={b}
                  onBook={() => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: b.id } })}
                />
              ))}</MenuFocusScope>
            ) : topUnread ? (
              <View style={styles.noCity}>
                <Text style={styles.noCityText}>Buddies in {city} could not be loaded.</Text>
                <Pressable accessibilityRole="button" onPress={() => { void loadTopBuddies(city); }}><Text style={styles.noCityLink}>Try again</Text></Pressable>
              </View>
            ) : (
              <View style={styles.noCity}>
                <Text style={styles.noCityText}>No verified Buddies in {city} yet.</Text>
                <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/(rent-a-buddy)/waitlist' as any, params: { city } })}>
                  <Text style={styles.noCityLink}>Join the waitlist →</Text>
                </Pressable>
              </View>
            )}
          </View>
        </>
      )}

      {/* Category Grid */}
      <View style={{ paddingHorizontal: 6 }}><TravelSectionHeader title="Browse by interest" /></View>
      <View style={styles.categoryGrid}>
        {CATEGORIES.map(cat => {
          const Icon = cat.icon;
          return (
            <Pressable accessibilityRole="button"
              key={cat.key}
              style={({ pressed }) => [styles.catCell, pressed && { opacity: layout.pressedOpacity }]}
              onPress={() => router.push({ pathname: '/(rent-a-buddy)/search' as any, params: { ...placeParams, category: cat.key } })}
            >
              <View style={styles.catIcon}>
                <Icon size={20} color={brand.strong} />
              </View>
              <Text style={styles.catLabel}>{cat.label}</Text>
              <Text style={styles.catDesc}>{cat.desc}</Text>
            </Pressable>
          );
        })}
      </View>

      {/* Safety */}
      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
        <SafetyAccordion />
      </View>

      {/* Legal disclaimer */}
      <View style={styles.disclaimer}>
        <View style={styles.disclaimerRow}>
          <Shield size={14} color={color.mute} />
          <Text style={styles.disclaimerTitle}>Community Companionship Only</Text>
        </View>
        <Text style={styles.disclaimerText}>
          Rent a Buddy is a local guide and travel companionship service. It is <Text style={{ fontWeight: '700' }}>not</Text> a dating,
          escort, adult-service, romantic, or sexual-service platform. All meetups begin at
          public locations. Both parties are responsible for their own safety and local law compliance.
          {'\n\n'}In a genuine emergency, contact local services immediately (112 / 911 / 999).
        </Text>
      </View>

      {/* Become a Buddy */}
      <View style={[styles.becomeCTA, { marginHorizontal: space.lg, marginTop: space.md, marginBottom: space.xl }]}>
        <Star size={20} color={color.signal} />
        <View style={{ flex: 1 }}>
          <Text style={styles.becomeTitle}>Share your city</Text>
          <Text style={styles.becomeSub}>Earn money helping travelers experience your destination authentically.</Text>
        </View>
        <Pressable accessibilityRole="button" style={styles.becomeBtn} onPress={() => router.push('/(rent-a-buddy)/become' as any)}>
          <Text style={styles.becomeBtnText}>Apply</Text>
          <ChevronRight size={14} color={color.signal} />
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  backRow: { paddingHorizontal: space.lg, paddingBottom: space.sm },
  hero: { paddingHorizontal: 22, paddingTop: space.sm, paddingBottom: space.sm },
  retry: { minHeight: 44, justifyContent: 'center' },
  disclaimer: {
    marginHorizontal: space.lg, marginTop: space.xl,
    backgroundColor: '#F7F7F7', borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    padding: space.lg,
  },
  disclaimerRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginBottom: space.sm },
  disclaimerTitle: { ...t.small, fontWeight: '700', color: color.ink, letterSpacing: 0.2 },
  disclaimerText: { ...t.small, color: color.mute, lineHeight: 18 },
  headline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.sm, paddingBottom: space.md },
  heroTitle: { ...t.hero, fontSize: 40, lineHeight: 48, fontWeight: '700', letterSpacing: -1.5, color: brand.ink },
  accent: { color: brand.orange },
  heroSub: { ...t.body, color: brand.secondary, marginBottom: space.lg },
  searchBox: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: 4,
    backgroundColor: color.paperRaised, borderRadius: 32, borderWidth: 1, borderColor: brand.line, minHeight: 60,
    shadowColor: '#443524', shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.08, shadowRadius: 12, elevation: 3,
  },
  destination: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: space.md },
  searchInput: { ...t.body, color: brand.ink, flex: 1 },
  searchBtn: {
    backgroundColor: brand.dark, borderRadius: 24, marginRight: -12, minHeight: 44, justifyContent: 'center',
    paddingHorizontal: space.lg, paddingVertical: space.sm,
  },
  searchBtnText: { ...t.bodyStrong, color: brand.paper },
  matchCard: {
    marginHorizontal: 22, marginVertical: 20,
    backgroundColor: brand.tint, borderRadius: 22, padding: 18,
    flexDirection: 'row', alignItems: 'center', gap: space.lg, flexWrap: 'wrap',
  },
  matchTitle: { ...t.heading, color: brand.ink, marginBottom: 6 },
  matchSub: { ...t.small, color: brand.secondary, lineHeight: 18 },
  matchBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: brand.orange, borderRadius: 24, minHeight: 44,
    paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  matchBtnText: { ...t.bodyStrong, color: brand.ink },
  savedRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    marginHorizontal: 22, borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: brand.line, paddingVertical: space.lg,
  },
  savedRowText: { ...t.bodyStrong, color: color.ink, flex: 1 },
  noCity: { padding: space.lg, alignItems: 'center', gap: space.sm },
  noCityText: { ...t.body, color: color.mute, textAlign: 'center' },
  noCityLink: { ...t.bodyStrong, color: brand.strong },
  suggestedCityLabel: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.lg, paddingBottom: space.xs },
  suggestedCityLabelText: { ...t.small, color: color.mute, flex: 1, lineHeight: 18 },
  suggestedCityLink: { ...t.small, fontWeight: '700', color: brand.strong },
  categoryGrid: {
    flexDirection: 'row', flexWrap: 'wrap',
    paddingHorizontal: 22, gap: space.md, marginTop: space.sm,
  },
  catCell: {
    flexGrow: 1, flexBasis: '45%', backgroundColor: color.paperRaised,
    borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
    padding: space.lg, gap: space.xs,
  },
  catIcon: {
    width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2,
    backgroundColor: brand.tint, alignItems: 'center', justifyContent: 'center',
    marginBottom: space.xs,
  },
  catLabel: { ...t.bodyStrong, color: color.ink },
  catDesc: { ...t.small, color: color.mute, lineHeight: 16 },
  becomeCTA: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1, borderColor: brand.line,
    padding: space.lg, ...shadow.card,
  },
  becomeTitle: { ...t.bodyStrong, color: color.ink },
  becomeSub: { ...t.small, color: color.mute, marginTop: 2, lineHeight: 16 },
  becomeBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  becomeBtnText: { ...t.bodyStrong, color: brand.strong },
});

const acc = StyleSheet.create({
  wrap: {
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1, borderColor: color.haze, overflow: 'hidden', ...shadow.card,
  },
  heading: { ...t.bodyStrong, color: color.ink, padding: space.lg, paddingBottom: space.sm },
  item: { borderTopWidth: 1, borderTopColor: color.haze, padding: space.lg },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  q: { ...t.bodyStrong, color: color.ink, flex: 1 },
  a: { ...t.body, color: color.mute, marginTop: space.sm, lineHeight: 20 },
});
