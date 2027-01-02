import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet,
  ActivityIndicator, RefreshControl, useWindowDimensions,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, CalendarX2, MapPin, PlaneTakeoff, Search, SlidersHorizontal, Sparkles, Ticket } from 'lucide-react-native';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { avatar } from '../../src/theme/tokens';
import { CityPhoto } from '../../src/components/ui/CityPhoto.tsx';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { ErrorState } from '../../src/components/ui/ErrorState.tsx';
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { PageClock } from '../../src/components/ui/DarkPage.tsx';
import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx';
import { SettingsSwitch, TextField } from '../../src/components/settings/SettingsUI.tsx';
import { Choices, Question } from '../../src/components/rentabuddy/BookingForm.tsx';
import { PAD, column, lineSize } from '../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyCard, BuddyCardSkeleton } from '../../src/components/BuddyCard';
import { MenuFocusScope } from '../../src/components/interaction/MenuFocusScope';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import type { Place } from '../../src/lib/location/placeTypes';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset';
import {
  searchBuddies, type BuddyProfile, type BuddyCategory, type BuddySortBy, type CoordPair,
} from '../../src/services/rentABuddy';
import { isTemporaryFailure } from '../../src/lib/refreshFailure';
import { StaleNote } from '../../src/components/rentabuddy/StaleNote';
import { bookingErrorCopy } from '../../src/services/rentABuddyBookingErrors';
import { webState } from '../../src/lib/spokenOnWeb.ts';


const CATEGORIES: { key: BuddyCategory | 'all'; label: string }[] = [
  { key: 'all',       label: 'All' },
  { key: 'city',      label: 'City Tour' },
  { key: 'arrival',   label: 'Arrival' },
  { key: 'nightlife', label: 'Nightlife' },
  { key: 'food',      label: 'Food' },
  { key: 'language',  label: 'Language' },
  { key: 'content',   label: 'Content' },
];

const SORT_OPTIONS: { key: BuddySortBy; label: string }[] = [
  { key: 'best_match',    label: 'Best Match' },
  { key: 'highest_rated', label: 'Top Rated' },
  { key: 'available_soon', label: 'Available Soon' },
  { key: 'price_low',     label: 'Price low to high' },
  { key: 'price_high',    label: 'Price high to low' },
  { key: 'response_time', label: 'Fastest Reply' },
  { key: 'newest',        label: 'Newest' },
];

const BUDGET_OPTS: { label: string; max: number | undefined }[] = [
  { label: 'Any',     max: undefined },
  { label: 'Up to $20/hr', max: 20 },
  { label: 'Up to $40/hr', max: 40 },
  { label: 'Up to $70/hr', max: 70 },
];

const RATING_OPTS: { label: string; min: number | undefined }[] = [
  { label: 'Any rating', min: undefined },
  { label: '4.0 and up', min: 4.0 },
  { label: '4.5 and up', min: 4.5 },
];

/** As Buddies' languages are written: "english " is English. */
const languageName = (typed: string) => typed.trim().toLowerCase().replace(/(^|[\s-])\p{L}/gu, (first) => first.toUpperCase());

const PER_PAGE = 10;

export default function Marketplace() {
  const plainInset = usePlainBottomInset();
  const insets = useSafeAreaInsets();
  const { width: screen, fontScale } = useWindowDimensions();
  const [photoHeight, setPhotoHeight] = useState(300);
  const [pastPhoto, setPastPhoto] = useState(false);
  const { fromQuiz, city: cityParam, ...asked } = useLocalSearchParams<{ fromQuiz?: string; city?: string; category?: string; language?: string; budget?: string; verified?: string }>(); // the Match Quiz hands over its answers

  const [city, setCity]                       = useState(cityParam ?? '');
  const [cityLat, setCityLat]                 = useState<number | undefined>(undefined);
  const [cityLng, setCityLng]                 = useState<number | undefined>(undefined);
  const [category, setCategory]               = useState<BuddyCategory | 'all'>(() => CATEGORIES.find((c) => c.key === asked.category)?.key ?? 'all');
  const [sortBy, setSortBy]                   = useState<BuddySortBy>('best_match');
  const [language, setLanguage]               = useState(asked.language ?? '');
  const [verifiedOnly, setVerifiedOnly]       = useState(asked.verified === '1');
  const [budgetIdx, setBudgetIdx]             = useState(() => Math.max(0, BUDGET_OPTS.findIndex((b) => b.max === Number(asked.budget))));
  const [ratingIdx, setRatingIdx]             = useState(0);
  const [filtersOpen, setFiltersOpen]         = useState(false);
  const [cityPickerOpen, setCityPickerOpen]   = useState(false);

  const [buddies, setBuddies]                 = useState<BuddyProfile[]>([]);
  const [page, setPage]                       = useState(1);
  const [total, setTotal]                     = useState(0);
  const [loading, setLoading]                 = useState(false);
  const [loadingMore, setLoadingMore]         = useState(false);
  const [refreshing, setRefreshing]           = useState(false);
  const [error, setError]                     = useState<string | null>(null);
  const [cityNotLaunched, setCityNotLaunched] = useState(false);
  const resultCount                           = useRef<Text>(null);
  const [stale, setStale]                     = useState(false);

  const budget = BUDGET_OPTS[budgetIdx];
  const rating = RATING_OPTS[ratingIdx];

  const load = useCallback(async (pg: number, silent = false) => {
    if (!city.trim()) return;
    if (pg === 1) {
      if (!silent) setLoading(true);
      setError(null);
      setCityNotLaunched(false);
    } else {
      setLoadingMore(true);
    }
    const res = await searchBuddies({
      city: city.trim(),
      ...((cityLat != null && cityLng != null
        ? { lat: cityLat, lng: cityLng }
        : {}) as CoordPair),
      ...(category !== 'all' ? { category: category as BuddyCategory } : {}),
      sortBy,
      verifiedOnly: verifiedOnly || undefined,
      ...(language.trim() ? { language: languageName(language) } : {}),
      ...(budget.max != null ? { maxBudgetUsd: budget.max } : {}),
      ...(rating.min != null ? { minRating: rating.min } : {}),
      page: pg,
      perPage: PER_PAGE,
    });
    if (pg === 1) {
      if (!silent) setLoading(false);
      setRefreshing(false);
    } else {
      setLoadingMore(false);
    }
    const kept = (pg > 1 || silent) && isTemporaryFailure(res); // the Buddies on screen stay
    setStale(kept);
    if (kept) return;
    if (!res.ok) {
      if (res.error === 'city_not_available' || res.error === 'city_not_launched') {
        setCityNotLaunched(true);
      } else {
        setError(bookingErrorCopy(res.error, 'Please try again.'));
      }
      if (pg === 1) setBuddies([]);
      return;
    }
    if (pg === 1) {
      setBuddies(res.data.buddies);
    } else {
      setBuddies(prev => [...prev, ...res.data.buddies]);
    }
    setTotal(res.data.total);
    setPage(pg);
  }, [city, cityLat, cityLng, category, sortBy, verifiedOnly, language, budget, rating]);

  useEffect(() => {
    if (city.trim().length > 1) load(1);
  }, [category, sortBy, verifiedOnly, budget, rating]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSearch   = () => load(1);
  const onLoadMore = () => load(page + 1);
  const onRefresh  = () => { setRefreshing(true); load(1, true); };

  const found = city.trim() && !loading && !error && !cityNotLaunched && buddies.length > 0;
  return (
    <View style={s.root}>
      {/* The clock is light on the photograph and dark once that has scrolled away */}
      <PageClock past={pastPhoto} />
      {/* The filters hold a text field, so the page makes room for the keyboard */}
      <FormScrollView
        automaticallyAdjustKeyboardInsets
        scrollEventThrottle={100}
        onScroll={(e) => setPastPhoto(e.nativeEvent.contentOffset.y > photoHeight - insets.top)}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={found ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} /> : undefined}
        contentContainerStyle={{ paddingBottom: plainInset + 24 }}
      >
        {/* The city that is searched, up to the clock */}
        <View style={[s.hero, { paddingTop: insets.top + 8 }]} onLayout={(e) => setPhotoHeight(e.nativeEvent.layout.height)}>
          {city.trim() ? <CityPhoto city={city} shade="hero" style={StyleSheet.absoluteFill} /> : <CityPhoto scene="crowd" shade="hero" style={StyleSheet.absoluteFill} />}
          <View style={[column, s.heroIn]}>
            <View style={s.top}>
              <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(rent-a-buddy)/')} hitSlop={8} style={({ pressed }) => [s.back, pressed && s.pressed]}>
                <ArrowLeft size={22} strokeWidth={2.4} color={brand.ink} />
              </Pressable>
              {fromQuiz === '1' && (
                <View style={s.quiz}><Text style={s.quizText}>Quiz matched</Text></View>
              )}
            </View>
            <TiltHeading lead="Find a" accent="Buddy" size={lineSize(['Find a'], Math.min(screen, 720) - 2 * PAD, fontScale, 66, 40)} color={brand.paper} accentColor={brand.accent} />

            {/* City search */}
            <View style={s.cityRow}>
              <Pressable accessibilityRole="button" accessibilityLabel={city ? `${city}, change city` : undefined} style={({ pressed }) => [s.cityButton, pressed && s.pressed]} onPress={() => setCityPickerOpen(true)}>
                <MapPin size={21} strokeWidth={2.4} color={brand.ink} />
                <Text style={[s.city, !city && s.cityEmpty]}>{city || 'City (e.g. Cebu)'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Search" style={({ pressed }) => [s.searchBtn, pressed && s.pressed]} hitSlop={6} onPress={onSearch}>
                <Search size={21} strokeWidth={2.5} color={brand.ink} />
              </Pressable>
            </View>
          </View>
        </View>

        <View style={column}>
          {/* Category filter chips */}
          <Chips options={CATEGORIES} chosen={category} onPick={setCategory} />

          {/* Sort */}
          <Text style={s.sortBy}>Sort by</Text>
          <Chips options={SORT_OPTIONS} chosen={sortBy} onPick={setSortBy} />

          <View style={s.tools}>
            {/* Advanced filter toggle */}
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: filtersOpen }} {...webState({ expanded: filtersOpen })} style={({ pressed }) => [s.tool, filtersOpen && s.toolOn, pressed && s.pressed]} onPress={() => setFiltersOpen(o => !o)}>
              <SlidersHorizontal size={19} strokeWidth={2.3} color={filtersOpen ? brand.paper : brand.ink} />
              <Text style={[s.toolText, filtersOpen && s.toolTextOn]}>{filtersOpen ? 'Hide filters' : 'More filters'}</Text>
            </Pressable>
            {/* Quick actions */}
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.tool, pressed && s.pressed]} onPress={() => router.push('/(rent-a-buddy)/match-quiz' as any)}>
              <Sparkles size={19} strokeWidth={2.3} color={brand.ink} />
              <Text style={s.toolText}>Match Quiz</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.tool, pressed && s.pressed]} onPress={() => router.push('/(rent-a-buddy)/request-buddy' as any)}>
              <Ticket size={19} strokeWidth={2.3} color={brand.ink} />
              <Text style={s.toolText}>Open Request</Text>
            </Pressable>
          </View>

          {filtersOpen && (
            <View style={s.panel}>
              {/* Language */}
              <Question title="Language needed">
                <TextField
                  style={s.panelInput}
                  placeholder="e.g. English, Spanish…" accessibilityLabel="Language needed"
                  value={language}
                  onChangeText={setLanguage}
                  returnKeyType="search"
                  onSubmitEditing={onSearch}
                />
              </Question>

              {/* Rating */}
              <Question title="Minimum rating">
                <Choices paper options={RATING_OPTS.map((r, i) => ({ key: i, label: r.label }))} chosen={ratingIdx} onPick={setRatingIdx} />
              </Question>

              {/* Budget */}
              <Question title="Max budget">
                <Choices paper options={BUDGET_OPTS.map((b, i) => ({ key: i, label: b.label }))} chosen={budgetIdx} onPick={setBudgetIdx} />
              </Question>

              {/* Verified only */}
              <View style={s.verified}>
                <Text style={s.verifiedText}>Verified buddies only</Text>
                <SettingsSwitch accessibilityLabel="Verified buddies only" value={verifiedOnly} onValueChange={setVerifiedOnly} />
              </View>
            </View>
          )}

          {/* Body */}
          {!city.trim() ? (
            <EmptyState icon={MapPin} title="Where to?" description="Enter a city to find available Buddies nearby." />
          ) : loading ? (
            <View accessible accessibilityLabel="Searching buddies…" accessibilityState={{ busy: true }} style={s.list}>
              <Text style={s.count}>Searching buddies…</Text>
              <BuddyCardSkeleton />
              <BuddyCardSkeleton />
            </View>
          ) : error ? (
            <ErrorState message={`Search failed. ${error}`} onRetry={() => load(1)} />
          ) : cityNotLaunched ? (
            <EmptyState
              icon={PlaneTakeoff}
              title={`Not available in ${city}`}
              description="Rent a Buddy hasn't launched in this city yet. Post an open request and we'll notify you when Buddies become available."
              primaryAction={{ label: 'Post an Open Request', onPress: () => router.push('/(rent-a-buddy)/request-buddy' as any) }}
            />
          ) : buddies.length === 0 ? (
            <EmptyState icon={CalendarX2} title="No Buddies found" description="Try a different category or city." />
          ) : (
            <View style={s.list}>
              <StaleNote show={stale} onRetry={onRefresh} />
              <Text ref={resultCount} style={s.count}>{total} Buddies in {city}</Text>
              <MenuFocusScope order={buddies.map(buddy => buddy.id)} fallback={resultCount}>
              {buddies.map(buddy => (
                <BuddyCard
                  key={buddy.id}
                  buddy={buddy}
                  availableNow={buddy.availableNow}
                  onPress={() => router.push({ pathname: '/(rent-a-buddy)/buddy/[id]', params: { id: buddy.id } } as any)}
                />
              ))}
              </MenuFocusScope>
              {buddies.length < total && (
                <Pressable accessibilityRole="button" accessibilityLabel="Load more" accessibilityState={{ busy: loadingMore }} {...webState({ busy: loadingMore })} style={({ pressed }) => [s.more, pressed && s.pressed]} onPress={onLoadMore} disabled={loadingMore}>
                  {loadingMore
                    ? <ActivityIndicator size="small" color={brand.paper} />
                    : <Text style={s.moreText}>Load more</Text>}
                </Pressable>
              )}
            </View>
          )}
        </View>
      </FormScrollView>

      {/* Universal city picker — canonical Places with coords for proximity ranking */}
      <GlobalPlacePicker
        visible={cityPickerOpen}
        onClose={() => setCityPickerOpen(false)}
        onSelect={(place: Place) => {
          setCityLat(place.lat ?? undefined);
          setCityLng(place.lng ?? undefined);
          setCity(place.city ?? place.name);
        }}
        mode="city"
        title="Find Buddies in…"
        usedFor="buddy_search"
      />
    </View>
  );
}

/** Choices on one line that runs off the edge of the page. */
function Chips<T extends string>({ options, chosen, onPick }: { options: readonly { key: T; label: string }[]; chosen: T; onPick: (key: T) => void }) {
  return (
    <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips}>
      {options.map(({ key, label }) => (
        <Pressable accessibilityRole="button" accessibilityState={{ selected: chosen === key }} {...webState({ selected: chosen === key })} key={key} style={({ pressed }) => [s.chip, chosen === key && s.chipOn, pressed && s.pressed]} onPress={() => onPick(key)}>
          <Text style={[s.chipText, chosen === key && s.chipTextOn]}>{label}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  hero: { minHeight: 380, overflow: 'hidden', backgroundColor: brand.ink },
  heroIn: { flex: 1, paddingHorizontal: PAD, paddingBottom: 24, justifyContent: 'flex-end', gap: 18 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 'auto' },
  back: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  quiz: { borderRadius: 18, paddingHorizontal: 15, paddingVertical: 9, backgroundColor: brand.orange },
  quizText: { fontSize: 14, lineHeight: 18, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  cityRow: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 32, padding: 6, backgroundColor: brand.paper },
  cityButton: { flex: 1, minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14 },
  city: { fontSize: 18, lineHeight: 24, fontWeight: '800', letterSpacing: -0.4, color: brand.ink, flex: 1 },
  cityEmpty: { fontWeight: '500', color: brand.secondary },
  searchBtn: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },

  chips: { paddingHorizontal: PAD, paddingTop: 18, gap: 8 },
  chip: { minHeight: 46, justifyContent: 'center', borderRadius: 23, paddingHorizontal: 18, paddingVertical: 10, backgroundColor: brand.soft },
  chipOn: { backgroundColor: brand.ink },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  chipTextOn: { color: brand.paper },
  sortBy: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, paddingHorizontal: PAD, marginTop: 22, marginBottom: -8 },

  tools: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: PAD, marginTop: 22 },
  tool: { flexGrow: 1, minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 25, paddingHorizontal: 15, paddingVertical: 11, backgroundColor: brand.tint },
  toolOn: { backgroundColor: brand.ink },
  toolText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  toolTextOn: { color: brand.paper },

  panel: { marginHorizontal: PAD, marginTop: 14, borderRadius: corner.card, padding: PAD, gap: 24, backgroundColor: brand.soft },
  panelInput: { backgroundColor: brand.paper },
  verified: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14 },
  verifiedText: { ...voice.card, color: brand.ink, flex: 1 },

  list: { paddingHorizontal: PAD, paddingTop: 32 },
  count: { ...voice.section, color: brand.ink, marginBottom: 18 },
  more: { minHeight: 56, alignItems: 'center', justifyContent: 'center', borderRadius: 28, paddingHorizontal: 22, paddingVertical: 14, backgroundColor: brand.ink },
  moreText: { ...voice.button, color: brand.paper },
});
