import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  Platform,
  View, Text, TextInput, Pressable, ScrollView, StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  Search, MapPin, Users, Shield,
  ChevronDown, ChevronUp, Star, Plane, ShoppingBag,
  Globe, Camera, Music, BookOpen, AlertCircle, Bell, Calendar,
} from 'lucide-react-native'; import { ArrowLeft, ChevronRight, HelpCircle } from '../../src/components/icons/directional';
import { color, space, radius, type as t, shadow, layout, avatar } from '../../src/theme/tokens';
import {
  TravelSectionHeader, HorizontalScrollStrip,
} from '../../src/components/primitives';
import { Stamp } from '../../src/components/ui';
import { BuddyCard, BuddyCardSkeleton } from '../../src/components/BuddyCard'; import { MenuFocusScope } from '../../src/components/interaction/MenuFocusScope'; import { isTemporaryFailure } from '../../src/lib/refreshFailure';
import { searchBuddies, getLaunchStatus, getAvailableNow, type BuddyProfile, type LaunchStatusResponse } from '../../src/services/rentABuddy';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OfflineMeetingCard } from '../../src/components/rentBuddy/OfflineMeetingCard';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { afterWindowReturns } from '../../src/hooks/androidWindowReturn.ts';
import { useIsOnScreen } from '../../src/hooks/useIsOnScreen.ts';
import { holdAnnouncements, holdForWindowReturn } from '../../src/components/interaction/menuAnnouncements.ts';
import { moveAccessibilityFocusTo } from '../../src/platform/input-assistance/components/a11yFocus.ts';
import type { Place } from '../../src/lib/location/placeTypes'; import { tr } from '../../src/i18n/index.ts'; import { trx } from '../../src/i18n/rich.ts'; import { lettersTyped } from '../../src/lib/signNames.ts'; import { useLocalEmergencyNumbers } from '../../src/components/rentabuddy/localEmergencyNumbers.ts';

const CATEGORIES = [
  { key: 'city', label: tr('buddy.cityExplorer'), icon: MapPin, desc: tr('buddy.navigateLikeALocal') },
  { key: 'nightlife', label: tr('buddy.nightlifeGuide'), icon: Music, desc: tr('buddy.safeFunNightsOut') },
  { key: 'language', label: tr('buddy.languageBridge'), icon: Globe, desc: tr('buddy.overcomeLanguageBarriers') },
  { key: 'shopping', label: tr('buddy.shoppingHelper'), icon: ShoppingBag, desc: tr('buddy.findBestLocalDeals') },
  { key: 'arrival', label: tr('buddy.airportArrival'), icon: Plane, desc: tr('buddy.smoothArrivalSupport') },
  { key: 'content', label: tr('buddy.contentCreator'), icon: Camera, desc: tr('buddy.filmExploreTogether') },
  { key: 'adventure', label: tr('buddy.groupAdventures'), icon: BookOpen, desc: tr('buddy.exploreTogetherGroup') },
  { key: 'other', label: tr('buddy.customRequest'), icon: HelpCircle, desc: tr('buddy.buildYourOwnExperience') },
] as const;

const SAFETY_ITEMS = [
  {
    q: tr('buddy.howAreBuddiesVerified'),
    a: tr('buddy.allBuddiesCompleteIdVerificationVideo'),
  },
  {
    q: tr('buddy.whatTrustScore'),
    a: tr('buddy.trustScoreCombinesVerifiedIdentityResponse'),
  },
  {
    q: tr('buddy.areMeetupsAlwaysPublic'),
    a: tr('buddy.byDefaultAllMeetupsStartPublicLocations'),
  },
  {
    q: tr('buddy.whatIfSomethingGoesWrong'),
    a: tr('buddy.everyBookingIncludesAppReportingOur'),
  },
];


function SafetyAccordion() {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <View style={acc.wrap}>
      <Text style={acc.heading}>{tr('buddy.yourSafetyComesFirst')}</Text>
      {SAFETY_ITEMS.map((item, i) => (
        <Pressable key={i} style={acc.item} onPress={() => setOpen(open === i ? null : i)}>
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
  if (lettersTyped(city) <= 2) return null;
  if (loading) return (
    <View style={bannerStyles.loading}>
      <ActivityIndicator size="small" color={color.signal} />
      <Text style={bannerStyles.loadingText}>{tr('buddy.checkingAvailability')}</Text>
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
      effectiveMessage = tr('buddy.noBuddiesRightNowAvailableBelow', { city, suggestedCity: info.suggestedCity });
    } else {
      effectiveMessage = tr('buddy.rentBuddyLiveNoBuddiesOnlineRight', { city });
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

  const textColor = hasNoBuddiesRightNow ? '#D97706'
    : isLive   ? '#059669'
    : isBeta   ? '#BE185D'
    : isPaused ? '#DC2626'
    : isWaitlist ? '#D97706'
    : '#6B7280';

  return (
    <View style={[bannerStyles.banner, { backgroundColor: bannerColor, borderColor }]}>
      <AlertCircle size={15} color={textColor} />
      <Text style={[bannerStyles.message, { color: textColor }]}>{effectiveMessage}</Text>
      {info.waitlistOpen && !isLive && !isBeta && (
        <Pressable
          style={[bannerStyles.pill, { borderColor }]}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/waitlist' as any, params: { city } })}
        >
          <Bell size={10} color={textColor} />
          <Text style={[bannerStyles.pillText, { color: textColor }]}>{tr('buddy.joinWaitlist')}</Text>
        </Pressable>
      )}
      {isBeta && (
        <Pressable
          style={[bannerStyles.pill, { borderColor }]}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/waitlist' as any, params: { city } })}
        >
          <Text style={[bannerStyles.pillText, { color: textColor }]}>{tr('buddy.requestBetaAccess')}</Text>
        </Pressable>
      )}
    </View>
  );
}

const bannerStyles = StyleSheet.create({
  loading: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginHorizontal: space.lg, marginTop: space.sm },
  loadingText: { ...t.small, color: color.mute, flexShrink: 1 },
  banner: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, marginHorizontal: space.lg, marginTop: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1, flexWrap: 'wrap' },
  message: { ...t.small, flex: 1, lineHeight: 18 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12, borderWidth: 1, backgroundColor: '#ffffff20', marginTop: 4 },
  pillText: { fontSize: 10, fontWeight: '700', flexShrink: 1 },
});

// ── Main landing screen ───────────────────────────────────────────────────────

export default function RentABuddyLanding({ tabBottomInset }: { tabBottomInset?: number } = {}) {
  const insets = useSafeAreaInsets();
  const [city, setCity] = useState('');
  const [cityCoords, setCityCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [cityPickerOpen, setCityPickerOpen] = useState(false); const [country, setCountry] = useState<string | null>(null), emergency = useLocalEmergencyNumbers(country);
  const [topBuddies, setTopBuddies] = useState<BuddyProfile[]>([]);
  const [loadingTop, setLoadingTop] = useState(false);
  const [topUnread, setTopUnread] = useState(false);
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

  const loadTopBuddies = useCallback(async (searchCity: string) => {
    if (!searchCity.trim()) return;
    setLoadingTop(true);
    const res = await searchBuddies({ city: searchCity, perPage: 4 });
    setLoadingTop(false);
    setTopUnread(isTemporaryFailure(res)); // unread is not "none in this city"
    if (res.ok) setTopBuddies(res.data.buddies);
    else setTopBuddies([]);
  }, []);

  // Available-now buddies for the typed city.
  useEffect(() => {
    if (city.trim().length < 2) {
      setAvailableNow([]);
      setAvailableNowCity(null);
      return;
    }
    let cancelled = false;
    getAvailableNow(city).then(res => {
      if (cancelled) return;
      if (res.ok) {
        setAvailableNow(res.data.buddies.slice(0, 6));
        setAvailableNowCity(city);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [city]);

  // Launch-status (debounced) — drives both the city banner and suggestedCity.
  useEffect(() => {
    if (lettersTyped(city) <= 2) {
      setLaunchInfo(null);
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
    if (lettersTyped(city) > 2) {
      const timer = setTimeout(() => loadTopBuddies(city), 600);
      return () => clearTimeout(timer);
    } else {
      setTopBuddies([]);
    }
  }, [city, loadTopBuddies]);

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
        {tabBottomInset === undefined && <Pressable ref={back} accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.canGoBack() ? router.back() : router.push('/(tabs)/' as any)} hitSlop={8} style={{ padding: 4 }}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>}
      </View>

      {/* Hero */}
      <View style={styles.hero}>
        <View style={styles.stampRow}>
          <Stamp label={tr('buddy.rentABuddy')} tone="signal" rotate={-1} />
        </View>
        <OfflineMeetingCard/>
        <Text style={styles.heroTitle}>{tr('buddy.connectTrustedLocalBuddy')}</Text>
        <Text style={styles.heroSub}>
          {tr('buddy.verifiedLocalsWhoHelpNavigateExplore')}
        </Text>

        <Pressable accessibilityRole="button" style={{paddingVertical:space.sm}} onPress={()=>router.push('/(rent-a-buddy)/marketplace-tools?mode=gaps' as any)}><Text>{tr('buddy.bookIntoTripsGap')}</Text></Pressable>
        <Pressable accessibilityRole="button" style={{paddingVertical:space.sm}} onPress={()=>router.push('/(rent-a-buddy)/marketplace-tools?mode=introductions' as any)}><Text>{tr('buddy.reviewNextCityIntroductions')}</Text></Pressable>
        <View style={styles.searchBox}>
          <Search size={16} color={color.mute} />
          <Pressable style={{ flex: 1 }} onPress={() => setCityPickerOpen(true)}>
            <Text
              style={[styles.searchInput, !city && { color: color.mute }]}
              numberOfLines={1}
            >
              {city || tr('buddy.enterCityOrDestination')}
            </Text>
          </Pressable>
          {city.trim().length > 0 && (
            <Pressable
              style={styles.searchBtn}
              onPress={() => router.push({
                pathname: '/(rent-a-buddy)/search' as any,
                params: {
                  city,
                  ...(cityCoords ? { lat: String(cityCoords.lat), lng: String(cityCoords.lng) } : {}),
                },
              })}
            >
              <Text style={styles.searchBtnText}>{tr('buddy.go')}</Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* Universal city picker — selections are canonical Places, not raw text */}
      <GlobalPlacePicker
        visible={cityPickerOpen}
        onClose={() => setCityPickerOpen(false)}
        onSelect={(place: Place) => {
          setCity(place.city ?? place.name); setCountry(place.countryCode ?? place.country);
          setCityCoords(place.lat != null && place.lng != null ? { lat: place.lat, lng: place.lng } : null);
        }}
        mode="city"
        title={tr('buddy.whereDoNeedBuddy')}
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
      <TravelSectionHeader
        kicker={tr('buddy.liveNow')}
        title={tr('buddy.availableNow')}
        onAction={() => router.push('/(rent-a-buddy)/search' as any)}
      />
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
              {tr('buddy.noBuddiesRightNowAvailable', { city, suggestedCity })}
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
          <Pressable
            style={{ paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: space.sm }}
            onPress={() => router.push({ pathname: '/(rent-a-buddy)/search' as any, params: { city: suggestedCity } })}
          >
            <Text style={styles.suggestedCityLink}>{tr('buddy.seeAllBuddiesIn', { suggestedCity })}</Text>
          </Pressable>
        </View>
      ) : (
        // No local buddies and no suggested city — plain empty state.
        <View style={{ paddingHorizontal: space.lg, paddingVertical: space.sm }}>
          <Text style={{ color: color.mute, fontSize: 14, lineHeight: 20 }}>
            {availableNowCity
              ? tr('buddy.noBuddiesAvailableRightNowCheckBack', { availableNowCity })
              : tr('buddy.enterCityAboveSeeWhosAvailableRight')}
          </Text>
        </View>
      )}

      {/* Match Me CTA */}
      <View style={styles.matchCard}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 120 }}>
          <Text style={styles.matchTitle}>{tr('buddy.notSureWhereStart')}</Text>
          <Text style={styles.matchSub}>{tr('buddy.answer5QuickQuestionsWellMatchRight')}</Text>
        </View>
        <Pressable
          style={styles.matchBtn}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/search' as any, params: { mode: 'quiz' } })}
        >
          <Users size={14} color={color.onInk} />
          <Text style={styles.matchBtnText}>{tr('buddy.matchMe')}</Text>
        </Pressable>
      </View>

      <Pressable accessibilityRole="button" style={styles.savedRow} onPress={() => router.push('/(rent-a-buddy)/my-bookings' as any)}>
        <Calendar size={16} color={color.signal} />
        <Text style={styles.savedRowText}>{tr('buddy.myBookings')}</Text>
        <ChevronRight size={16} color={color.mute} />
      </Pressable>

      {/* Saved Buddies */}
      <Pressable
        ref={savedRow} accessibilityRole="button"
        style={styles.savedRow}
        onPress={() => router.push('/(rent-a-buddy)/saved' as any)}
      >
        <Star size={16} color={color.signal} />
        <Text style={styles.savedRowText}>{tr('buddy.savedBuddies')}</Text>
        <ChevronRight size={16} color={color.mute} />
      </Pressable>

      {/* Top Buddies in City */}
      {lettersTyped(city) > 2 && (
        <>
          <TravelSectionHeader
            kicker={tr('buddy.topRated')}
            title={tr('buddy.topBuddiesIn', { city })}
            onAction={() => router.push({ pathname: '/(rent-a-buddy)/search' as any, params: { city } })}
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
                <Text style={styles.noCityText}>{tr('buddy.buddiesCouldNotLoaded', { city })}</Text>
                <Pressable onPress={() => { void loadTopBuddies(city); }}><Text style={styles.noCityLink}>{tr('common.tryAgain')}</Text></Pressable>
              </View>
            ) : (
              <View style={styles.noCity}>
                <Text style={styles.noCityText}>{tr('buddy.noVerifiedBuddiesYet', { city })}</Text>
                <Pressable onPress={() => router.push({ pathname: '/(rent-a-buddy)/waitlist' as any, params: { city } })}>
                  <Text style={styles.noCityLink}>{tr('buddy.joinTheWaitlist')}</Text>
                </Pressable>
              </View>
            )}
          </View>
        </>
      )}

      {/* Category Grid */}
      <TravelSectionHeader kicker={tr('buddy.browseByType')} title={tr('buddy.whatKindBuddyDoNeed')} />
      <View style={styles.categoryGrid}>
        {CATEGORIES.map(cat => {
          const Icon = cat.icon;
          return (
            <Pressable
              key={cat.key}
              style={({ pressed }) => [styles.catCell, pressed && { opacity: layout.pressedOpacity }]}
              onPress={() => router.push({ pathname: '/(rent-a-buddy)/search' as any, params: { category: cat.key, city } })}
            >
              <View style={styles.catIcon}>
                <Icon size={20} color={color.deep} />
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
          <Text style={styles.disclaimerTitle}>{tr('buddy.communityCompanionshipOnly')}</Text>
        </View>
        <Text style={styles.disclaimerText}>
          {trx('buddy.rentBuddyLocalGuideTravelCompanionship', { text: <Text style={{ fontWeight: '700' }}>{tr('buddy.not')}</Text>, numbers: emergency.numbers })


}{emergency.confirm ? `\n${emergency.confirm}` : ''}
        </Text>
      </View>

      {/* Become a Buddy */}
      <View style={[styles.becomeCTA, { marginHorizontal: space.lg, marginTop: space.md, marginBottom: space.xl }]}>
        <Star size={20} color={color.signal} />
        <View style={{ flex: 1 }}>
          <Text style={styles.becomeTitle}>{tr('buddy.shareYourCity')}</Text>
          <Text style={styles.becomeSub}>{tr('buddy.earnMoneyHelpingTravelersExperience')}</Text>
        </View>
        <Pressable style={styles.becomeBtn} onPress={() => router.push('/(rent-a-buddy)/become' as any)}>
          <Text style={styles.becomeBtnText}>{tr('buddyHost.apply')}</Text>
          <ChevronRight size={14} color={color.signal} />
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  backRow: { paddingHorizontal: space.lg, paddingBottom: space.sm },
  hero: { paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.lg },
  disclaimer: {
    marginHorizontal: space.lg, marginTop: space.xl,
    backgroundColor: '#F7F7F7', borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    padding: space.lg,
  },
  disclaimerRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginBottom: space.sm },
  disclaimerTitle: { ...t.small, fontWeight: '700', color: color.ink, letterSpacing: 0.2, flexShrink: 1 },
  disclaimerText: { ...t.small, color: color.mute, lineHeight: 18 },
  stampRow: { marginBottom: space.md },
  heroTitle: { ...t.hero, color: color.ink, marginBottom: space.sm },
  heroSub: { ...t.body, color: color.mute, marginBottom: space.lg, lineHeight: 22 },
  searchBox: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1.5, borderColor: color.haze,
    paddingHorizontal: space.md, ...shadow.card,
    height: 48,
  },
  searchInput: { ...t.body, color: color.ink, flex: 1, minWidth: 0, marginStart: space.sm },
  searchBtn: {
    backgroundColor: color.signal, borderRadius: radius.sm,
    paddingHorizontal: space.md, paddingVertical: space.xs,
  },
  searchBtnText: { ...t.small, fontWeight: '800', color: color.onInk },
  matchCard: {
    marginHorizontal: space.lg, marginTop: space.lg,
    backgroundColor: color.ink, borderRadius: radius.lg,
    padding: space.xl, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.lg,
    ...shadow.float,
  },
  matchTitle: { ...t.bodyStrong, color: color.onInk, marginBottom: 4 },
  matchSub: { ...t.small, color: color.onInkMute, lineHeight: 18 },
  matchBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: color.signal, borderRadius: radius.md,
    paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  matchBtnText: { ...t.bodyStrong, color: color.onInk, flexShrink: 1 },
  savedRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    marginHorizontal: space.lg, marginTop: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    paddingHorizontal: space.lg, paddingVertical: space.md, ...shadow.card,
  },
  savedRowText: { ...t.bodyStrong, color: color.ink, flex: 1 },
  noCity: { padding: space.lg, alignItems: 'center', gap: space.sm },
  noCityText: { ...t.body, color: color.mute, textAlign: 'center' },
  noCityLink: { ...t.bodyStrong, color: color.signal },
  suggestedCityLabel: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.lg, paddingBottom: space.xs },
  suggestedCityLabelText: { ...t.small, color: color.mute, flex: 1, lineHeight: 18 },
  suggestedCityLink: { ...t.small, fontWeight: '700', color: color.signal },
  categoryGrid: {
    flexDirection: 'row', flexWrap: 'wrap',
    paddingHorizontal: space.lg, gap: space.md, marginTop: space.sm,
  },
  catCell: {
    width: '47%', backgroundColor: color.paperRaised,
    borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
    padding: space.lg, gap: space.xs, ...shadow.card,
  },
  catIcon: {
    width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2,
    backgroundColor: '#EAF2F5', alignItems: 'center', justifyContent: 'center',
    marginBottom: space.xs,
  },
  catLabel: { ...t.bodyStrong, color: color.ink },
  catDesc: { ...t.small, color: color.mute, lineHeight: 16 },
  becomeCTA: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1.5, borderColor: color.signal,
    padding: space.lg, ...shadow.card,
  },
  becomeTitle: { ...t.bodyStrong, color: color.ink },
  becomeSub: { ...t.small, color: color.mute, marginTop: 2, lineHeight: 16 },
  becomeBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  becomeBtnText: { ...t.bodyStrong, color: color.signal, flexShrink: 1 },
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
