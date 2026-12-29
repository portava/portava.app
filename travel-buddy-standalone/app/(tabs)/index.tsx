import { EventMenuScrollView } from '../../src/features/eventMenu/EventMenuScrollView.tsx';
import React, { useState, useEffect } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet, RefreshControl, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { NotificationBell } from '../../src/components/NotificationBell';
import { FitsCard, FlexibleStrip } from '../../src/components/PulseFits';
import { ExploreTodaySection } from '../../src/components/ExploreTodaySection';
import { useCityPulse } from '../../src/hooks/useCityPulse'; import { useUnderShareSheet } from '../../src/hooks/useUnderShareSheet';
import { useRentABuddyFlag } from '../../src/hooks/useRentABuddyFlag';
import { getLaunchStatus, type BuddyCategory } from '../../src/services/rentABuddy';
import { fetchPreferences } from '../../src/services/intelligence';
import { DestinationGlobe, PlanGlyph } from '../../src/components/ui/TravelGlyphs';
import { RumaziMark } from '../../src/components/ui/RumaziMark';
import { TiltWord } from '../../src/components/ui/TiltWord';
import { brand } from '../../src/theme/brand';
import { color, space, type as t, avatar } from '../../src/theme/tokens';
import { useLocationContext } from '../../src/context/LocationContext';
import { ManualCityPicker } from '../../src/components/ManualCityPicker';
import { LayoverModeSheet } from '../../src/components/layover/LayoverModeSheet';
import { ActiveLayoverPill } from '../../src/components/layover/ActiveLayoverPill';
import { Users, MapPin, MessageCircle, ArrowUpRight } from 'lucide-react-native';
import { LivePulseRail } from '../../src/components/LivePulseRail';
import { useLivePulse } from '../../src/hooks/useLivePulse';
import { useLayoverAwareBottomInset } from '../../src/hooks/useBottomInset';
import { useScreenTiming } from '../../src/hooks/useScreenTiming';
import { LayoverSessionProvider } from '../../src/context/LayoverSessionContext';
import { useScreenFocused } from '../../src/hooks/useScreenFocused';

import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch';
import { useCircleFlag } from '../../src/hooks/useCircleFlag';
import { CircleCompassSuggestions } from '../../src/components/CircleCompassSuggestions';
import { PeopleYouMayKnow } from '../../src/components/PeopleYouMayKnow';

import { EventSession } from '../../src/features/eventMenu/EventSession'; import { spokenValue } from '../../src/lib/spokenValue.ts';

const buddyCategories = [
  ['Arrival Help', 'arrival'], ['City Tour', 'city'], ['Nightlife', 'nightlife'],
  ['Language', 'language'], ['Content', 'content'],
] as const satisfies ReadonlyArray<readonly [string, BuddyCategory]>;

function Pulse() {
  const { width, fontScale } = useWindowDimensions();
  const displaySize = Math.min(58, Math.round(width * 0.132));
  const display = { fontSize: displaySize, lineHeight: Math.ceil(displaySize * 1.06), letterSpacing: -0.039 * displaySize };
  const [layoverSheetOpen, setLayoverSheetOpen] = useState(false);
  const [interests, setInterests] = useState<string[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const { enabled: circleEnabled } = useCircleFlag();
  const { enabled: rentBuddyEnabled } = useRentABuddyFlag();

  const bottomInset = useLayoverAwareBottomInset();
  const { markFirstContent, epoch } = useScreenTiming('Pulse');
  const { locationState, openCityPicker } = useLocationContext();
  const focused = useScreenFocused();
  const activeCity = locationState.place.city ?? null;
  const buddySearch = `/(rent-a-buddy)/search?city=${encodeURIComponent(activeCity ?? '')}`;
  const activeCitySlug = (activeCity ?? '').toLowerCase().replace(/\s+/g, '-');

  // Single source of truth for "are buddies actually available in this city" —
  // same /rent-buddy/launch-status.availableNowCount field the Rent-a-Buddy
  // landing page and its "Available Now" list read.
  const [buddyResult, setBuddyResult] = useState<{ city: string; count: number | null } | null>(null);
  const buddyAvailableCount = buddyResult?.city === activeCity ? buddyResult?.count : undefined;
  useEffect(() => {
    if (!focused || !rentBuddyEnabled || !activeCity) return;
    setBuddyResult(null);
    let cancelled = false;
    // Debounce by ~300 ms so rapid city-picker scrolling doesn't fire a
    // network request for every intermediate city — only the final selection.
    const timer = setTimeout(() => {
      getLaunchStatus(activeCity).then((res) => {
        if (cancelled) return;
        const count = res.ok ? res.data.availableNowCount : null;
        setBuddyResult({ city: activeCity, count: typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null });
      }).catch(() => { if (!cancelled) setBuddyResult({ city: activeCity, count: null }); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [focused, rentBuddyEnabled, activeCity, refreshKey]);

  // The preference owner returns explicit interests and inferred history. Its
  // response does not carry the v2 consent decision for using history on Pulse.
  useEffect(() => {
    let active = true;
    fetchPreferences().then(result => {
      const selected = result.data?.explicit?.interests;
      if (active && result.ok && Array.isArray(selected)) {
        setInterests(selected.filter((value): value is string => typeof value === 'string')
          .map(value => value.trim().toLowerCase()));
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  const {
    buckets, events, status, refresh: refreshCity, loading: cityLoading,
    error: cityError, sessionId: cityPulseSessionId,
  } = useUnderShareSheet(useCityPulse({ currentCitySlug: activeCitySlug, cityName: activeCity ?? undefined, paused: !focused, interests }));

  const livePulse = useLivePulse({
    paused: !focused,
    context: activeCitySlug ? 'currentCity' : 'myPlans',
    citySlug: activeCitySlug || undefined,
    lat: locationState.coords?.lat,
    lng: locationState.coords?.lng,
  });

  const fits = buckets.fitsAvailability ?? [];
  const nearby = buckets.openNearby ?? [];
  const hasContent = Boolean(livePulse.items?.length || events?.length);
  useEffect(() => {
    if (hasContent) markFirstContent();
  }, [epoch, hasContent, markFirstContent]);

  return (
    <View style={{ flex: 1, backgroundColor: brand.paper }}>
      <EventMenuScrollView automaticallyAdjustKeyboardInsets
        testID="pulse-overview"
        contentContainerStyle={{ paddingBottom: bottomInset }}
        refreshControl={
          <RefreshControl refreshing={Boolean(cityLoading || livePulse.loading)} onRefresh={() => {
            setRefreshKey(value => value + 1);
            refreshCity();
            livePulse.refresh();
          }} tintColor={brand.strong} />
        }
      >
        <AppHeader
          variant="primary"
          title="Rumazi"
          titleMark={<RumaziMark size={33} />}
          rightActions={[
            { icon: <NotificationBell style={{ padding: 11 }} />, accessibilityLabel: 'Notifications' },
            { icon: <MessageCircle size={23} strokeWidth={1.9} color={color.ink} />, onPress: () => router.push('/(tabs)/messages' as any), accessibilityLabel: 'Messages' },
          ]}
        />
        <View style={styles.intro}>
          <View style={styles.headline} accessible accessibilityRole="header"
            accessibilityLabel={activeCity ? 'What’s on today?' : 'Where to next?'}>
            <View style={styles.titleGroup}>
              <Text style={[styles.display, display]}>{activeCity ? 'What’s on' : 'Where to'}</Text>
              <TiltWord style={[styles.display, display, styles.accent]}>{activeCity ? 'today?' : 'next?'}</TiltWord>
            </View>
            {fontScale <= 1.05 && (
              <View pointerEvents="none" style={styles.globe}>
                <DestinationGlobe size={Math.min(145, Math.round(width * (activeCity ? 0.30 : 0.34)))} />
              </View>
            )}
          </View>
          <Pressable
            style={({ pressed }) => [styles.city, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={activeCity ? 'Change city' : 'Choose a city to see local events'}
            accessibilityValue={spokenValue(activeCity)}
            onPress={openCityPicker}
          >
            <MapPin size={22} color={brand.ink} strokeWidth={1.9} />
            <Text style={styles.cityText}>{activeCity || 'Choose a city'}</Text>
            <View style={styles.go}><ArrowUpRight size={21} color={brand.ink} /></View>
          </Pressable>
        </View>
        <View style={styles.planLinks}>
          <Pressable style={({pressed}) => [styles.planLink, pressed && styles.pressed]} accessibilityRole="button" onPress={() => router.push('/(tabs)/trips')}>
            <PlanGlyph type="trips" />
            <Text style={styles.planLinkText}>Trips and plans</Text>
          </Pressable>
          <Pressable style={({pressed}) => [styles.planLink, pressed && styles.pressed]} accessibilityRole="button" onPress={() => router.push('/(tabs)/events')}>
            <PlanGlyph type="events" />
            <Text style={styles.planLinkText}>Events</Text>
          </Pressable>
          <Pressable style={({pressed}) => [styles.planLink, pressed && styles.pressed]} accessibilityRole="button" onPress={() => setLayoverSheetOpen(true)}>
            <PlanGlyph type="layover" />
            <Text style={styles.planLinkText}>Layover Mode</Text>
          </Pressable>
        </View>
        <LivePulseRail pulse={livePulse} cityPickerInHeader />

        {activeCity && (
          <View style={styles.preferences}>
            <EventSession scope={{surface:"pulse",city:activeCity}} onPublished={refreshCity}/>
          </View>
        )}
        {activeCity && (
          cityError ? (
            <Pressable style={styles.empty} accessibilityRole="button" onPress={refreshCity}>
              <Text style={styles.emptyTitle}>City events unavailable · Retry</Text>
            </Pressable>
          ) : cityLoading && !events.length ? (
            <Text style={styles.emptySub}>Loading city events…</Text>
          ) : status === 'not_set' ? (
            // ── Explore Today — user has no availability set ─────────────────
            // Availability improves personalisation but must not gate Pulse's
            // usefulness. Show what's happening in the city right now instead of
            // a dead-end message telling the user to set availability first.
            <ExploreTodaySection events={events} city={activeCity} sessionId={cityPulseSessionId} />
          ) : (
            <>
              {/* Fits your time — only visible when availability is set */}
              <View style={styles.fitsHead}>
                <Text style={styles.sectionTitle}>Fits your time</Text>
                <View style={styles.insideBadge}><Text style={styles.insideText}>Inside your availability</Text></View>
              </View>
              {fits.length === 0 ? (
                <View style={styles.empty}>
                  <Text style={styles.emptyTitle}>No plans fit your availability yet.</Text>
                </View>
              ) : (
                <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.fitsStrip}>
                  {fits.map((e) => <FitsCard key={e.id} ev={e} sessionId={cityPulseSessionId} />)}
                </EventMenuScrollView>
              )}

              {nearby.length > 0 && (
                <>
                  <View style={styles.fitsHead}><Text style={styles.sectionTitle}>Also nearby</Text></View>
                  <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.fitsStrip}>
                    {nearby.map(event => <FitsCard key={event.id} ev={event} sessionId={cityPulseSessionId} />)}
                  </EventMenuScrollView>
                </>
              )}
              <FlexibleStrip events={buckets.flexible ?? []} sessionId={cityPulseSessionId} />
            </>
          )
        )}

        {rentBuddyEnabled && activeCity && (
          <View style={styles.buddyModule}>
            {/* Module header */}
            <View style={styles.buddyModuleHead}>
              <View style={{ flex: 1 }}>
                <Text style={styles.buddyModuleTitle}>
                  {buddyAvailableCount && buddyAvailableCount > 0
                    ? `Available Buddies in ${activeCity ?? 'your city'}`
                    : `Rent a Buddy in ${activeCity ?? 'your city'}`}
                </Text>
                <Text style={styles.buddyModuleCount}>
                  {buddyAvailableCount === undefined
                    ? 'Checking availability…'
                    : buddyAvailableCount === null ? 'Availability unavailable'
                    : buddyAvailableCount > 0
                      ? 'Local buddies available'
                      : `No buddies online right now in ${activeCity} — check back soon`}
                </Text>
              </View>
              <Pressable accessibilityRole="button" onPress={() => router.push((buddySearch + '&mode=results') as any)}>
                <Text style={styles.buddyModuleViewAll}>View all →</Text>
              </Pressable>
            </View>
            {/* Top category chips */}
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.buddyCategoryRow}>
              {buddyCategories.map(([label, category]) => (
                <Pressable accessibilityRole="button"
                  key={category}
                  style={styles.buddyCategoryChip}
                  onPress={() => router.push(`${buddySearch}&category=${category}` as any)}
                >
                  <Text style={styles.buddyCategoryText}>{label}</Text>
                </Pressable>
              ))}
            </ScrollView>
            {/* Browse all buddies CTA */}
            <Pressable accessibilityRole="button"
              style={styles.buddyBrowseBtn}
              onPress={() => router.push(buddySearch as any)}
            >
              <Users size={16} color={brand.paper} />
              <Text style={styles.buddyBrowseBtnText}>Browse local buddies in {activeCity}</Text>
            </Pressable>
          </View>
        )}
        {focused && circleEnabled && <CircleCompassSuggestions refreshKey={refreshKey} />}
        {focused && <PeopleYouMayKnow refreshKey={refreshKey} />}
      </EventMenuScrollView>
      <ManualCityPicker />

      {/* Layover Mode */}
      <ActiveLayoverPill />
      <LayoverModeSheet
        visible={layoverSheetOpen}
        onClose={() => setLayoverSheetOpen(false)}
        initialCity={activeCity}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  intro: { paddingHorizontal: 22, paddingTop: 12, gap: 22 },
  headline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  titleGroup: { flex: 1, alignItems: 'flex-start', paddingBottom: 10 },
  display: { color: brand.ink, fontWeight: '700' },
  accent: { color: brand.orange, marginTop: -3 },
  globe: { marginRight: -4, marginLeft: -10 },
  city: {
    minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: 12,
    borderRadius: 32, paddingLeft: 19, paddingRight: 10, paddingVertical: 9,
    backgroundColor: '#FFFFFF', borderColor: brand.line, borderWidth: 1,
    shadowColor: '#443524', shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.08, shadowRadius: 12, elevation: 3,
  },
  go: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  cityText: { fontSize: 17, fontWeight: '600', letterSpacing: -0.4, color: brand.ink, flex: 1 },
  pressed: { opacity: 0.64, transform: [{ scale: 0.98 }] },
  planLinks: { flexDirection: 'row', marginHorizontal: 14, paddingTop: 26, paddingBottom: 24 },
  planLink: { flex: 1, minWidth: 0, alignItems: 'center', gap: 9 },
  planLinkText: { ...t.small, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, textAlign: 'center' },
  preferences: { marginHorizontal: 22, marginTop: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderColor: brand.line },
  fitsHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, marginTop: space.lg, marginBottom: space.md, flexWrap: 'wrap' },
  sectionTitle: { ...t.title, color: color.ink, fontSize: 20 },
  insideBadge: { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: 999, paddingHorizontal: space.sm, paddingVertical: 3 },
  insideText: { ...t.small, color: color.deep, fontSize: 11, fontWeight: '600' },
  fitsStrip: { gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.sm },
  empty: { marginHorizontal: space.lg, padding: space.lg, borderRadius: 14, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  emptyTitle: { ...t.bodyStrong, color: color.ink },
  emptySub: { ...t.small, color: color.mute, margin: space.lg },
  buddyModule: { marginHorizontal: space.lg, paddingVertical: space.xl, gap: space.md, borderTopColor: brand.line, borderTopWidth: 1, marginTop: space.lg },
  buddyModuleHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  buddyModuleTitle: { ...t.heading, color: brand.ink },
  buddyModuleCount: { ...t.small, color: brand.secondary, marginTop: space.xs },
  buddyModuleViewAll: { ...t.small, color: brand.strong, fontWeight: '700', paddingVertical: 13 },
  buddyCategoryRow: { gap: space.sm },
  buddyCategoryChip: { borderWidth: 1, borderColor: brand.line, borderRadius: 22, paddingHorizontal: space.md, minHeight: 44, justifyContent: 'center', backgroundColor: color.paperRaised },
  buddyCategoryText: { ...t.small, fontWeight: '600', color: brand.ink },
  buddyBrowseBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: brand.dark, borderRadius: 24, padding: 14 },
  buddyBrowseBtnText: { ...t.bodyStrong, color: brand.paper, flexShrink: 1 },
});


export default function PulseScreen() {
  const viewerEpoch = useInputAccountEpoch();
  return (
    <ScreenErrorBoundary>
      <LayoverSessionProvider>
        <Pulse key={viewerEpoch} />
      </LayoverSessionProvider>
    </ScreenErrorBoundary>
  );
}
