import { EventMenuScrollView } from '../../src/features/eventMenu/EventMenuScrollView.tsx';
import React, { useState, useEffect, useMemo } from 'react';
import { Platform, View, Text, ScrollView, Pressable, StyleSheet, RefreshControl } from 'react-native';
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
import { PulseHero } from '../../src/components/pulse/PulseHero';
import { PlanTiles } from '../../src/components/pulse/PlanTiles';
import { CityCount } from '../../src/components/pulse/CityCount';
import { CityEventsNote } from '../../src/components/pulse/CityEventsNote';
import type { CityEvent } from '../../src/types/models';
import type { Calm } from '../../src/components/pulse/Heartbeat';
import { activitiesAround, collectActivities, countActivities } from '../../src/components/pulse/cityBeat';
import { ServeOnce } from '../../src/components/pulse/serveOnce';
import { useMinuteClock } from '../../src/components/pulse/useMinuteClock'; import { keyboardInRows } from '../../src/components/pulse/focusInRow.ts';
import { useHeroClock } from '../../src/components/trips/PageHero';
import { PageClock } from '../../src/components/ui/DarkPage';
import { useMediaSurfaceActivity } from '../../src/hooks/useMediaSurfaceActivity';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CityPhoto } from '../../src/components/ui/CityPhoto';
import { PulseCities } from '../../src/components/PulseCities';
import { useSession } from '../../src/context/SessionContext';
import { RumaziMark } from '../../src/components/ui/RumaziMark';
import { useIsDesktop } from '../../src/hooks/useBreakpoint';
import { brand, corner, voice } from '../../src/theme/brand';
import { space, type as t, avatar } from '../../src/theme/tokens';
import { useLocationContext } from '../../src/context/LocationContext';
import { ManualCityPicker } from '../../src/components/ManualCityPicker';
import { LayoverModeSheet } from '../../src/components/layover/LayoverModeSheet';
import { ActiveLayoverPill } from '../../src/components/layover/ActiveLayoverPill';
import { ArrowRight, MessageCircle } from 'lucide-react-native';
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

import { EventSession } from '../../src/features/eventMenu/EventSession';

const buddyCategories = [
  ['Arrival Help', 'arrival'], ['City Tour', 'city'], ['Nightlife', 'nightlife'],
  ['Language', 'language'], ['Content', 'content'],
] as const satisfies ReadonlyArray<readonly [string, BuddyCategory]>;

function Pulse() {
  const { configured } = useSession();
  const preview = configured === false;
  const [layoverSheetOpen, setLayoverSheetOpen] = useState(false);
  const [interests, setInterests] = useState<string[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const { enabled: circleEnabled } = useCircleFlag();
  const { enabled: rentBuddyEnabled } = useRentABuddyFlag();

  const bottomInset = useLayoverAwareBottomInset(), insets = useSafeAreaInsets();
  const { markFirstContent, epoch } = useScreenTiming('Pulse');
  const { locationState, openCityPicker } = useLocationContext();
  const focused = useScreenFocused();
  const isDesktop = useIsDesktop();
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
  } = useUnderShareSheet(useCityPulse({ currentCitySlug: activeCitySlug, cityName: activeCity ?? undefined, paused: !focused || preview, interests }));

  const livePulse = useLivePulse({
    paused: !focused || preview,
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

  // ── The moving top ─────────────────────────────────────────────────────────
  const { active } = useMediaSurfaceActivity(() => {});
  const now = useMinuteClock(active);
  const all = collectActivities(livePulse.items ?? [], events ?? [], fits);
  const around = activitiesAround(all, now);
  // What moves up there does not stand below it in the same form.
  const aroundKey = around.map(one => one.id).join();
  const above = useMemo(() => new Set(aroundKey.split(',').filter(Boolean)), [aroundKey]);
  const newOnesFirst = (list: CityEvent[]) => [...list.filter(one => !above.has(one.id)), ...list.filter(one => above.has(one.id))];
  const zone = events?.find(event => event.timezone)?.timezone ?? null;
  const { onScroll, onHeroLayout, past } = useHeroClock(undefined, insets.top);

  const refreshAll = () => {
    setRefreshKey(value => value + 1);
    refreshCity();
    livePulse.refresh();
  };
  // Live Pulse often answers first, with a trip or a gem. That says nothing about the events of the city yet.
  const waiting = Boolean((cityLoading && !events?.length) || (livePulse.loading && !hasContent));
  // While nothing is on the line the top says why, and offers the one thing that helps. Without a city that is the
  // button that chooses one.
  let calm: Calm | null = null;
  if (activeCity && !around.length) {
    if (preview) calm = { title: 'Live events are not part of this preview.' };
    else if (waiting) calm = { title: `Taking the pulse of ${activeCity}…`, waiting: true };
    else if (cityError) calm = { title: 'City events are not loading', text: 'Check your connection and try again.', action: { label: 'Try again', onPress: refreshAll } };
    else if (events?.length) calm = { title: 'Quiet for the next few hours', text: 'The whole day is below. Or start something yourself.', action: { label: 'Create a plan', onPress: () => router.push('/trip/new' as any) } };
    else calm = { title: `Nothing on the calendar in ${activeCity} today`, text: 'Be the first. Create a plan for today.', action: { label: 'Create a plan', onPress: () => router.push('/trip/new' as any) } };
  }

  const tiles = (
    <PlanTiles
      onTrips={() => router.push('/(tabs)/trips')}
      onEvents={() => router.push('/(tabs)/events')}
      onPeople={() => router.push('/discover')}
      onLayover={() => setLayoverSheetOpen(true)}
    />
  );
  // The ways to plan stand after the life of the city, unless there is none to show.
  const tilesFirst = preview || (!hasContent && !waiting);

  return (
    <View style={{ flex: 1, backgroundColor: brand.paper }} {...keyboardInRows}>
      <PageClock past={past} />
      <ServeOnce>
      <EventMenuScrollView automaticallyAdjustKeyboardInsets
        testID="pulse-overview"
        onScroll={onScroll}
        scrollEventThrottle={32}
        style={Platform.OS === 'web' && ({ scrollPaddingBottom: bottomInset } as object) /* the keyboard stops above the bar */}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        refreshControl={
          <RefreshControl refreshing={Boolean(cityLoading || livePulse.loading)} onRefresh={refreshAll} tintColor={brand.strong} />
        }
      >
        <PulseHero activeCity={activeCity} focused={active && !past} onChooseCity={openCityPicker} onLayout={onHeroLayout}
          activities={around} now={now} zone={zone} inSight={!past} calm={calm}
          liveSession={livePulse.sessionId} citySession={cityPulseSessionId} onActionDone={livePulse.refresh}>
          <AppHeader
            variant="primary"
            onPhoto
            // On desktop the sidebar beside this page already carries the brand.
            title={isDesktop ? 'Pulse' : 'Rumazi'}
            titleMark={isDesktop ? undefined : <RumaziMark size={32} inverse />}
            rightActions={[
              { icon: <NotificationBell style={styles.tool} tint={brand.paper} />, accessibilityLabel: 'Notifications' },
              { icon: <View style={styles.tool}><MessageCircle size={21} strokeWidth={2} color={brand.paper} /></View>, onPress: () => router.push('/(tabs)/messages' as any), accessibilityLabel: 'Messages' },
            ]}
          />
        </PulseHero>
        <CityCount counts={countActivities(all, now)} />
        {(preview || (!activeCity && !hasContent && !livePulse.loading)) &&
          <PulseCities focused={active} activeCity={activeCity} />}
        {tilesFirst && tiles}
        <LivePulseRail pulse={livePulse} above={above} cityPickerInHeader preview={preview} />

        {activeCity && !preview && (
          cityError ? (
            // With an empty line the top has said it already, with the same button.
            around.length > 0 && <CityEventsNote onRetry={refreshCity} />
          ) : cityLoading && !events.length ? (
            around.length > 0 && <CityEventsNote />
          ) : status === 'not_set' ? (
            // ── Explore Today — user has no availability set ─────────────────
            // Availability improves personalisation but must not gate Pulse's
            // usefulness. Show what's happening in the city right now instead of
            // a dead-end message telling the user to set availability first.
            (events.length > 0 || !calm) && <ExploreTodaySection events={events} city={activeCity} sessionId={cityPulseSessionId} above={above} now={now} />
          ) : (
            <>
              {/* Fits your time — only visible when availability is set */}
              {fits.length > 0 && (
                <>
                  <View style={styles.fitsHead}>
                    <Text style={styles.sectionTitle}>Fits your time</Text>
                    <View style={styles.insideBadge}><Text style={styles.insideText}>Inside your availability</Text></View>
                  </View>
                  <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.fitsStrip}>
                    {newOnesFirst(fits).map((e) => <FitsCard key={e.id} ev={e} sessionId={cityPulseSessionId} />)}
                  </EventMenuScrollView>
                </>
              )}

              {nearby.length > 0 && (
                <>
                  <View style={styles.fitsHead}><Text style={styles.sectionTitle}>Also nearby</Text></View>
                  <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.fitsStrip}>
                    {newOnesFirst(nearby).map(event => <FitsCard key={event.id} ev={event} sessionId={cityPulseSessionId} />)}
                  </EventMenuScrollView>
                </>
              )}
              <FlexibleStrip events={newOnesFirst(buckets.flexible ?? [])} sessionId={cityPulseSessionId} />
              {/* What there is comes before the news that none of it fits. */}
              {fits.length === 0 && (events.length > 0 || !calm) && <Text style={styles.noFit}>No plans fit your availability yet.</Text>}
            </>
          )
        )}
        {activeCity && !preview && (
          <View style={styles.preferences}>
            <EventSession scope={{surface:"pulse",city:activeCity}} onPublished={refreshCity}/>
          </View>
        )}

        {rentBuddyEnabled && !preview && activeCity && (
          <CityPhoto scene="coffee" shade="even" width={900} height={900} style={styles.buddyModule}>
            <View>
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
                    : `No buddies online right now in ${activeCity}. Check back soon.`}
              </Text>
            </View>
            {/* Top category chips */}
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={styles.buddyCategories} contentContainerStyle={styles.buddyCategoryRow}>
              {buddyCategories.map(([label, category]) => (
                <Pressable accessibilityRole="button"
                  key={category}
                  style={({ pressed }) => [styles.buddyCategoryChip, pressed && styles.pressed]}
                  onPress={() => router.push(`${buddySearch}&category=${category}` as any)}
                >
                  <Text style={styles.buddyCategoryText}>{label}</Text>
                </Pressable>
              ))}
            </ScrollView>
            {/* Browse all buddies CTA */}
            <Pressable accessibilityRole="button"
              style={({ pressed }) => [styles.buddyBrowseBtn, pressed && styles.pressed]}
              onPress={() => router.push(buddySearch as any)}
            >
              <Text style={styles.buddyBrowseBtnText}>Browse local buddies in {activeCity}</Text>
              <ArrowRight size={18} color={brand.ink} strokeWidth={2.4} />
            </Pressable>
            <Pressable accessibilityRole="button" style={styles.buddyModuleViewAll} onPress={() => router.push((buddySearch + '&mode=results') as any)}>
              <Text style={styles.buddyModuleViewAllText}>View all →</Text>
            </Pressable>
          </CityPhoto>
        )}
        {focused && circleEnabled && <CircleCompassSuggestions refreshKey={refreshKey} />}
        {focused && <PeopleYouMayKnow refreshKey={refreshKey} />}
        {!tilesFirst && tiles}
      </EventMenuScrollView>
      </ServeOnce>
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
  tool: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, padding: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.42)' },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  preferences: { marginHorizontal: 20, marginTop: space.lg },
  fitsHead: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: 20, marginTop: 34, marginBottom: 14, flexWrap: 'wrap' },
  sectionTitle: { ...voice.section, color: brand.ink },
  insideBadge: { backgroundColor: brand.soft, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 5 },
  insideText: { ...t.small, color: brand.secondary, fontSize: 12, fontWeight: '600' },
  fitsStrip: { gap: space.md, paddingHorizontal: 20, paddingBottom: space.sm },
  noFit: { ...t.body, fontSize: 16, color: brand.secondary, marginHorizontal: 20, marginTop: space.lg },
  buddyModule: { marginHorizontal: 16, marginTop: 36, padding: 22, paddingTop: 26, gap: 20, borderRadius: corner.card },
  buddyModuleTitle: { ...voice.section, color: brand.paper },
  buddyModuleCount: { ...t.body, color: brand.paper, marginTop: 6 },
  buddyCategories: { marginHorizontal: -22 },
  buddyCategoryRow: { gap: space.sm, paddingHorizontal: 22 },
  buddyCategoryChip: { borderRadius: 22, paddingHorizontal: space.lg, minHeight: 44, justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.55)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.34)' },
  buddyCategoryText: { ...t.small, fontSize: 14, fontWeight: '700', letterSpacing: -0.2, color: brand.paper },
  buddyBrowseBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, backgroundColor: brand.orange, borderRadius: 27, minHeight: 54, paddingHorizontal: 20, paddingVertical: 14 },
  buddyBrowseBtnText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  buddyModuleViewAll: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: -10, marginBottom: -10 },
  buddyModuleViewAllText: { ...voice.button, color: brand.paper },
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
