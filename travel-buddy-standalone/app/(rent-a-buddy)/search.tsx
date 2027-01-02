import React, { useState, useEffect, useRef, useCallback, Component } from 'react';
import {
  View, Text, Pressable, FlatList, ScrollView,
  StyleSheet, RefreshControl, useWindowDimensions,
} from 'react-native';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft, ArrowRight, ChevronDown, ListChecks, MapPin, RefreshCw, X,
} from 'lucide-react-native';
import { avatar } from '../../src/theme/tokens';
import { brand, corner, displayText, fitDisplay, voice } from '../../src/theme/brand';
import { PlanBento } from '../../src/components/rentBuddy/PlanBento';
import { BuddyRow, BuddyRowSkeleton } from '../../src/components/rentBuddy/BuddyRow';
import { AppointmentRow } from '../../src/components/rentBuddy/AppointmentRow';
import { ServiceChips } from '../../src/components/rentBuddy/ServiceChips';
import {
  searchBuddies,
  type BuddyProfile, type BuddyCategory, type CoordPair,
} from '../../src/services/rentABuddy';
import { isTemporaryFailure } from '../../src/lib/refreshFailure';
import { StaleNote } from '../../src/components/rentabuddy/StaleNote';
import { bookingErrorCopy } from '../../src/services/rentABuddyBookingErrors';
import { useLocationContext } from '../../src/context/LocationContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CompassBuddyRow } from '../../src/components/compass/CompassBuddyRow';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import type { Place } from '../../src/lib/location/placeTypes';

class CompassBuddyErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() { return { hasError: true }; }
  render() { return this.state.hasError ? null : this.props.children; }
}

type ScreenMode = 'categories' | 'results';

const book = (id: string) => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: id } });

export default function RentABuddySearch() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ tripId?: string; city?: string; category?: string; mode?: string; bookingDate?: string; lat?: string; lng?: string }>();
  const { resolvedLocation } = useLocationContext();
  // Same city resolution CompassBuddyRow uses (canonical location, not a
  // blank manual field) — so this screen's "All" tab never contradicts the
  // Compass-matched row rendered a few lines above it on the same screen.
  const fallbackCity = resolvedLocation.place.city ?? null;
  const sameCity = !params.city || params.city.trim().toLowerCase() === fallbackCity?.trim().toLowerCase();
  const hasRouteCoords = params.lat !== undefined || params.lng !== undefined;
  const lat = hasRouteCoords ? (params.lat?.trim() ? Number(params.lat) : undefined) : sameCity ? resolvedLocation.coords?.lat : undefined;
  const lng = hasRouteCoords ? (params.lng?.trim() ? Number(params.lng) : undefined) : sameCity ? resolvedLocation.coords?.lng : undefined;
  const validCoords = lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  // Older Pulse cards used the display labels as deeplink keys.
  const category = params.category === 'arrival_help' ? 'arrival' : params.category === 'city_tour' ? 'city' : params.category;

  const [bookingDate] = useState<string | undefined>(params.bookingDate);

  const [mode, setMode] = useState<ScreenMode>(
    (params.category || params.mode === 'results') ? 'results' : 'categories'
  );
  const [city, setCity] = useState(params.city ?? fallbackCity ?? '');
  const [cityLat, setCityLat] = useState<number | undefined>(
    validCoords ? lat : undefined,
  );
  const [cityLng, setCityLng] = useState<number | undefined>(
    validCoords ? lng : undefined,
  );
  // The point of the city, for the radar. Never the fallback above, which can be where the person stands: it goes into an address.
  const [cityPoint, setCityPoint] = useState<{ lat: string; lng: string } | null>(
    hasRouteCoords && validCoords ? { lat: String(lat), lng: String(lng) } : null,
  );
  const [cityPickerOpen, setCityPickerOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<BuddyCategory | undefined>(
    category as BuddyCategory | undefined
  );

  const [buddies, setBuddies] = useState<BuddyProfile[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);

  // "Buddies elsewhere" fallback — shown instead of a bare dead end when the
  // resolved/typed city genuinely has none, so a real (honestly city-labeled)
  // result is always the outcome of a search, never a silent zero.
  const [elsewhereBuddies, setElsewhereBuddies] = useState<BuddyProfile[]>([]);
  const [elsewhereLoading, setElsewhereLoading] = useState(false);

  const searchGeneration = useRef(0);
  const paging = useRef(false);
  const [stale, setStale] = useState(false);
  const [imageWindow, setImageWindow] = useState({ first: 0, last: 5 });
  const updateImageWindow = useRef(({ viewableItems }: { viewableItems: { index: number | null }[] }) => {
    const indices = viewableItems.flatMap(row => row.index == null ? [] : [row.index]);
    if (!indices.length) return;
    const first = Math.max(0, Math.min(...indices) - 2);
    const last = Math.max(...indices) + 2;
    setImageWindow(old => old.first === first && old.last === last ? old : { first, last });
  }).current;

  /** `again`: the same search as the results on screen, which stay when it gets no answer. */
  const doSearch = useCallback(async (reset = true, again = !reset) => {
    if (!city.trim() || (!reset && paging.current)) return;
    const generation = reset ? ++searchGeneration.current : searchGeneration.current;
    paging.current = true;
    if (reset) { setImageWindow({ first: 0, last: 5 }); setElsewhereLoading(false); }
    const nextPage = reset ? 1 : page + 1;
    if (reset) { setLoading(true); setError(null); setElsewhereBuddies([]); }
    try {
    const res = await searchBuddies({
      city,
      ...((cityLat != null && cityLng != null
        ? { lat: cityLat, lng: cityLng }
        : {}) as CoordPair),
      category: selectedCategory,
      page: nextPage,
      perPage: 10,
      ...(bookingDate ? { date: bookingDate } : {}),
    });
    if (generation !== searchGeneration.current) return;
    const kept = again && isTemporaryFailure(res);
    setStale(kept);
    if (kept) return;
    if (!res.ok) { setError(bookingErrorCopy(res.error, 'Search failed. Please try again.')); return; }
    const newBuddies = res.data.buddies;
    setBuddies(reset ? newBuddies : prev => [...prev, ...newBuddies]);
    setTotal(res.data.total);
    setPage(nextPage);
    // Honest fallback: this city genuinely has none — show real, correctly
    // city-labeled Buddies from elsewhere rather than a bare dead end that
    // contradicts the Compass row on the previous screen.
    if (reset && newBuddies.length === 0) {
      setElsewhereLoading(true);
      const elsewhereRes = await searchBuddies({ city: '', category: selectedCategory, perPage: 6 });
      if (generation !== searchGeneration.current) return;
      setElsewhereLoading(false);
      setElsewhereBuddies(elsewhereRes.ok ? elsewhereRes.data.buddies.filter(b => b.city !== city) : []);
    }
    setHasMore(newBuddies.length === 10 && (nextPage * 10) < res.data.total);
    } catch {
      // A rejected promise must never strand the results on skeletons
      // with no error (beta-audit P2 fix).
      if (generation === searchGeneration.current) setError('Search failed. Please try again.');
    } finally {
      if (generation === searchGeneration.current) {
        paging.current = false; setLoading(false); setRefreshing(false); setElsewhereLoading(false);
      }
    }
  }, [city, cityLat, cityLng, selectedCategory, page, bookingDate]);

  useEffect(() => {
    setImageWindow({ first: 0, last: 5 });
    if (mode === 'results') void doSearch(true);
    return () => { searchGeneration.current++; paging.current = false; };
  }, [mode, selectedCategory, city, cityLat, cityLng, bookingDate]);

  /** Match Me is the radar, wherever it is asked for. The five questions open on top of it. */
  const radar = {
    pathname: '/(rent-a-buddy)/radar' as any,
    params: {
      ...(city.trim() ? { city: city.trim() } : {}), ...cityPoint,
      ...(params.tripId ? { tripId: params.tripId } : {}), ...(bookingDate ? { bookingDate } : {}),
    },
  };

  const handleCategorySelect = (cat: BuddyCategory) => {
    setSelectedCategory(cat);
    setMode('results');
  };

  const handleBack = () => {
    if (mode === 'results') {
      setMode('categories');
      setBuddies([]);
      setError(null);
    } else {
      if (router.canGoBack()) router.back();
      else router.push('/(rent-a-buddy)/' as any);
    }
  };

  const { width: windowWidth, fontScale } = useWindowDimensions();
  const column = Math.min(windowWidth, 720), shrink = Math.max(1, Math.min(fontScale, 1.35));
  const bottom = 40 + insets.bottom;
  /** Then the waitlist or the second try is the thing to do, and one orange button is enough. */
  const nobody = !loading && buddies.length === 0;
  /** Somebody who comes with a trip or a day has an appointment to plan, so the way to it stands above the people. */
  const planned = !!(params.tripId || bookingDate);
  const appointment = <AppointmentRow city={city} tripId={params.tripId} bookingDate={bookingDate} service={selectedCategory} />;
  const heading = (lines: string[]) => [displayText(Math.round(fitDisplay(lines, column - 40, 48, 30) / shrink)), styles.heading];

  // An older way in: the questions were on this page.
  if (params.mode === 'quiz') return <Redirect href={{ ...radar, params: { ...radar.params, quiz: '1' } }} />;

  return (
    <View style={styles.page}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back"
          style={({ pressed }) => [styles.round, pressed && styles.pressed]}
          onPress={handleBack}
        >
          <ArrowLeft size={23} strokeWidth={2.2} color={brand.ink} />
        </Pressable>

        <View style={styles.place}>
          <Pressable accessibilityRole="button" accessibilityHint="Opens the city picker" style={({ pressed }) => [styles.placeBtn, pressed && styles.pressed]} onPress={() => setCityPickerOpen(true)}>
            <MapPin size={18} strokeWidth={2.3} color={brand.ink} />
            <Text style={styles.placeText} numberOfLines={1}>{city || 'City or destination…'}</Text>
            {!city && <ChevronDown size={17} strokeWidth={2.4} color={brand.ink} />}
          </Pressable>
          {city.length > 0 && (
            <Pressable accessibilityRole="button" accessibilityLabel="Clear city" style={({ pressed }) => [styles.clear, pressed && styles.pressed]} onPress={() => { setCity(''); setCityLat(undefined); setCityLng(undefined); setCityPoint(null); setBuddies([]); setMode('categories'); }}>
              <X size={18} strokeWidth={2.4} color={brand.ink} />
            </Pressable>
          )}
        </View>

        {/* Universal city picker — canonical Places drive proximity-ranked results */}
        <GlobalPlacePicker
          visible={cityPickerOpen}
          onClose={() => setCityPickerOpen(false)}
          onSelect={(place: Place) => {
            setCityLat(place.lat ?? undefined);
            setCityLng(place.lng ?? undefined);
            setCity(place.city ?? place.name);
            setCityPoint(place.lat != null && place.lng != null && place.source !== 'gps' ? { lat: String(place.lat), lng: String(place.lng) } : null);
            setMode('results');
          }}
          mode="city"
          title="Search Buddies in…"
          usedFor="buddy_search"
        />

        {mode === 'results' && (
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.match, nobody && styles.matchInk, pressed && styles.pressed]}
            onPress={() => router.push(radar)}
          >
            <Text style={[styles.matchText, nobody && styles.onInk]}>Match</Text>
          </Pressable>
        )}
      </View>

      {/* Category filter row in results mode */}
      {mode === 'results' && (
        <View style={styles.filters}><ServiceChips value={selectedCategory} onChange={next => {
          setSelectedCategory(next);
          if (!next) void doSearch(true);
        }} /></View>
      )}

      {/* CATEGORIES mode */}
      {mode === 'categories' && (
        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: bottom }}>
          <View style={styles.column}>
            <Text accessibilityRole="header" style={heading(['What kind of Buddy', 'do you need?'])}>What kind of Buddy do you need?</Text>
            <PlanBento city={city} onPick={handleCategorySelect} />
            <Pressable accessibilityRole="button"
              style={({ pressed }) => [styles.quizCTA, pressed && styles.pressed]}
              onPress={() => router.push({ ...radar, params: { ...radar.params, quiz: '1' } })}
            >
              <ListChecks size={30} strokeWidth={2.1} color={brand.accent} />
              <View style={styles.grow}>
                <Text style={styles.quizCTATitle}>Let us match you</Text>
                <Text style={styles.quizCTASub}>Five quick questions, and you see who fits.</Text>
              </View>
              <ArrowRight size={24} strokeWidth={2.3} color={brand.paper} />
            </Pressable>
            <View style={styles.compass}>
              <CompassBuddyErrorBoundary>
                <CompassBuddyRow city={city.trim() || null} />
              </CompassBuddyErrorBoundary>
            </View>
            {appointment}
          </View>
        </ScrollView>
      )}

      {/* RESULTS mode */}
      {mode === 'results' && (
        <>
          {!city.trim() ? (
            // Distinct from "zero results" — nobody has told this screen
            // where to search yet, so say that plainly instead of implying
            // no Buddies exist anywhere.
            <View style={[styles.column, styles.message]}>
              <Text accessibilityRole="header" style={styles.messageTitle}>Enter a city to search Buddies</Text>
              <Text style={styles.messageText}>Pick a destination and we’ll show local Buddies there.</Text>
              <Pressable accessibilityRole="button" style={({ pressed }) => [styles.main, pressed && styles.pressed]} onPress={() => setCityPickerOpen(true)}>
                <MapPin size={20} strokeWidth={2.3} color={brand.ink} /><Text style={styles.mainText}>Choose a city</Text>
              </Pressable>
            </View>
          ) : loading && !refreshing ? (
            <View style={[styles.column, styles.rows]}><BuddyRowSkeleton count={5} /></View>
          ) : error ? (
            <View style={[styles.column, styles.message]}>
              <Text accessibilityRole="alert" style={styles.messageTitle}>{error}</Text>
              <Pressable accessibilityRole="button" style={({ pressed }) => [styles.main, pressed && styles.pressed]} onPress={() => doSearch(true)}>
                <RefreshCw size={20} strokeWidth={2.4} color={brand.ink} /><Text style={styles.mainText}>Try again</Text>
              </Pressable>
            </View>
          ) : buddies.length === 0 ? (
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: bottom }}>
              <View style={styles.column}>
                <View style={styles.message}>
                  <Text accessibilityRole="header" style={styles.messageTitle}>{`No Buddies in ${city} yet`}</Text>
                  <Text style={styles.messageText}>Join the waitlist and we’ll notify you when one becomes available here.</Text>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [styles.main, pressed && styles.pressed]} onPress={() => router.push({ pathname: '/(rent-a-buddy)/waitlist' as any, params: { city } })}>
                    <Text style={styles.mainText}>Join Waitlist</Text>
                  </Pressable>
                </View>
                {elsewhereLoading ? (
                  <View style={styles.rows}><BuddyRowSkeleton /></View>
                ) : elsewhereBuddies.length > 0 ? (
                  <View style={styles.elsewhere}>
                    <Text accessibilityRole="header" style={styles.elsewhereTitle}>Buddies in other cities</Text>
                    <View style={styles.rows}>
                      {elsewhereBuddies.map(b => (
                        <BuddyRow
                          key={b.id}
                          id={b.id}
                          buddy={b}
                          avatarUrl={b.coverPhotoUrl}
                          line={[b.city, b.tagline ?? b.bio].filter(Boolean).join('. ')}
                          does="Book"
                          onPress={() => book(b.id)}
                        />
                      ))}
                    </View>
                  </View>
                ) : null}
                {appointment}
              </View>
            </ScrollView>
          ) : (
            <FlatList
              data={buddies}
              onViewableItemsChanged={updateImageWindow}
              initialNumToRender={8}
              extraData={imageWindow}
              keyExtractor={item => item.id}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[styles.column, styles.rows, { paddingBottom: bottom }]}
              ListHeaderComponent={
                <>
                  {planned && <View style={styles.outOfRows}>{appointment}</View>}
                  <StaleNote show={stale} onRetry={() => { void doSearch(true, true); }} />
                  <Text accessibilityRole="header" style={styles.resultsCount}>
                    {total} {total === 1 ? 'Buddy' : 'Buddies'} {city ? `in ${city}` : ''}
                  </Text>
                </>
              }
              ListFooterComponent={planned ? null : <View style={styles.outOfRows}>{appointment}</View>}
              renderItem={({ item, index }) => (
                <BuddyRow
                  id={item.id}
                  buddy={item}
                  avatarUrl={index >= imageWindow.first && index <= imageWindow.last ? item.coverPhotoUrl : undefined}
                  avatarPriority={index < 4 ? 'high' : 'normal'}
                  line={item.tagline ?? item.bio}
                  does="Book"
                  onPress={() => book(item.id)}
                />
              )}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={() => { setRefreshing(true); doSearch(true, true); }}
                  tintColor={brand.orange}
                />
              }
              onEndReached={() => { if (hasMore && !loading) doSearch(false); }}
              onEndReachedThreshold={0.3}
            />
          )}
        </>
      )}

    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  column: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingBottom: 10, width: '100%', maxWidth: 720, alignSelf: 'center' },
  round: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  place: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 48, borderRadius: 24, backgroundColor: brand.soft },
  placeBtn: { flex: 1, minWidth: 0, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 17, paddingRight: 8 },
  placeText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  clear: { width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2, alignItems: 'center', justifyContent: 'center' },
  match: { minHeight: 48, justifyContent: 'center', borderRadius: 24, paddingHorizontal: 18, backgroundColor: brand.orange },
  matchInk: { backgroundColor: brand.ink },
  onInk: { color: brand.paper },
  matchText: { ...voice.button, color: brand.ink },
  filters: { paddingBottom: 6 },
  heading: { color: brand.ink, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 20 },
  quizCTA: { flexDirection: 'row', alignItems: 'center', gap: 16, marginHorizontal: 16, marginTop: 24, minHeight: 104, borderRadius: corner.card, paddingHorizontal: 22, paddingVertical: 20, backgroundColor: brand.ink },
  quizCTATitle: { ...voice.section, fontSize: 25, lineHeight: 29, color: brand.paper },
  quizCTASub: { fontSize: 15, lineHeight: 20, letterSpacing: -0.25, color: brand.onInk, paddingTop: 2 },
  grow: { flex: 1, minWidth: 0 },
  compass: { paddingTop: 24 },
  rows: { paddingHorizontal: 8, paddingTop: 8 },
  outOfRows: { marginHorizontal: -8 },
  resultsCount: { ...voice.section, color: brand.ink, paddingHorizontal: 10, paddingTop: 8, paddingBottom: 6 },
  message: { paddingHorizontal: 20, paddingTop: 28, gap: 12, alignItems: 'flex-start' },
  messageTitle: { ...voice.section, fontSize: 34, lineHeight: 37, fontWeight: '900', letterSpacing: -1.3, color: brand.ink },
  messageText: { fontSize: 17, lineHeight: 23, letterSpacing: -0.35, color: brand.secondary },
  main: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 58, alignSelf: 'stretch', marginTop: 10, borderRadius: 29, paddingHorizontal: 24, paddingVertical: 14, backgroundColor: brand.orange },
  mainText: { ...voice.button, fontSize: 18, lineHeight: 23, color: brand.ink, flexShrink: 1 },
  elsewhere: { paddingTop: 36 },
  elsewhereTitle: { ...voice.section, color: brand.ink, paddingHorizontal: 20 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
});
