import { EventMenuScrollView } from '../../src/features/eventMenu/EventMenuScrollView.tsx';
import React, { useState, useEffect } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet, RefreshControl } from 'react-native';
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
import { color, space, type as t, avatar } from '../../src/theme/tokens';
import { useLocationContext } from '../../src/context/LocationContext';
import { ManualCityPicker } from '../../src/components/ManualCityPicker';
import { LayoverModeSheet } from '../../src/components/layover/LayoverModeSheet';
import { ActiveLayoverPill } from '../../src/components/layover/ActiveLayoverPill';
import { Plane, Users, MapPin, MessageCircle, CalendarDays } from 'lucide-react-native';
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

import { EventSession } from '../../src/features/eventMenu/EventSession'; import { tr } from '../../src/i18n/index.ts';

const buddyCategories = [
  [tr('posts.arrivalHelp'), 'arrival'], [tr('posts.cityTour'), 'city'], [tr('posts.nightlife'), 'nightlife'],
  [tr('posts.language'), 'language'], [tr('posts.content'), 'content'],
] as const satisfies ReadonlyArray<readonly [string, BuddyCategory]>;

function Pulse() {
  const [layoverSheetOpen, setLayoverSheetOpen] = useState(false);
  const [interests, setInterests] = useState<string[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const { enabled: circleEnabled } = useCircleFlag();
  const { enabled: rentBuddyEnabled } = useRentABuddyFlag();

  const bottomInset = useLayoverAwareBottomInset();
  const { markFirstContent, epoch } = useScreenTiming('Pulse'); // i18n-ignore: the name of a measurement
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
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <EventMenuScrollView automaticallyAdjustKeyboardInsets
        testID="pulse-overview"
        contentContainerStyle={{ paddingBottom: bottomInset }}
        refreshControl={
          <RefreshControl refreshing={Boolean(cityLoading || livePulse.loading)} onRefresh={() => {
            setRefreshKey(value => value + 1);
            refreshCity();
            livePulse.refresh();
          }} tintColor={color.signal} />
        }
      >
        <AppHeader
          variant="primary"
          title={tr('posts.pulse')}
          rightActions={[
            { icon: <NotificationBell />, accessibilityLabel: tr('posts.notifications') },
            { icon: <MessageCircle size={22} color={color.ink} />, onPress: () => router.push('/(tabs)/messages' as any), accessibilityLabel: tr('posts.messages') },
          ]}
        />
        {activeCity && (
          <Pressable style={styles.cityCta} accessibilityRole="button" accessibilityLabel={tr('posts.changeCity')} onPress={openCityPicker}>
            <MapPin size={16} color={color.signal} />
            <Text style={styles.cityCtaText}>{activeCity}</Text>
          </Pressable>
        )}
        <View style={styles.planLinks}>
          <Pressable style={styles.planLink} accessibilityRole="button" onPress={() => router.push('/(tabs)/trips')}>
            <Plane size={18} color={color.ink} />
            <Text style={styles.planLinkText}>{tr('posts.tripsAndPlans')}</Text>
          </Pressable>
          <Pressable style={styles.planLink} accessibilityRole="button" onPress={() => router.push('/(tabs)/events')}>
            <CalendarDays size={18} color={color.ink} />
            <Text style={styles.planLinkText}>{tr('posts.events')}</Text>
          </Pressable>
        </View>
        {activeCity && <EventSession scope={{surface:"pulse",city:activeCity}} onPublished={refreshCity}/>}
        <LivePulseRail pulse={livePulse} />

        {activeCity ? (
          cityError ? (
            <Pressable style={styles.empty} accessibilityRole="button" onPress={refreshCity}>
              <Text style={styles.emptyTitle}>{tr('posts.cityEventsUnavailableRetry')}</Text>
            </Pressable>
          ) : cityLoading && !events.length ? (
            <Text style={styles.emptySub}>{tr('posts.loadingCityEvents')}</Text>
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
                <Text style={styles.sectionTitle}>{tr('posts.fitsYourTime')}</Text>
                <View style={styles.insideBadge}><Text style={styles.insideText}>{tr('posts.insideYourAvailability')}</Text></View>
              </View>
              {fits.length === 0 ? (
                <View style={styles.empty}>
                  <Text style={styles.emptyTitle}>{tr('posts.noPlansFitAvailabilityYet')}</Text>
                </View>
              ) : (
                <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.fitsStrip}>
                  {fits.map((e) => <FitsCard key={e.id} ev={e} sessionId={cityPulseSessionId} />)}
                </EventMenuScrollView>
              )}

              {nearby.length > 0 && (
                <>
                  <View style={styles.fitsHead}><Text style={styles.sectionTitle}>{tr('posts.alsoNearby')}</Text></View>
                  <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.fitsStrip}>
                    {nearby.map(event => <FitsCard key={event.id} ev={event} sessionId={cityPulseSessionId} />)}
                  </EventMenuScrollView>
                </>
              )}
              <FlexibleStrip events={buckets.flexible ?? []} sessionId={cityPulseSessionId} />
            </>
          )
        ) : (
          <Pressable style={styles.cityCta} onPress={openCityPicker}>
            <MapPin size={16} color={color.signal} />
            <Text style={styles.cityCtaText}>{tr('posts.chooseCitySeeLocalEvents')}</Text>
          </Pressable>
        )}

        {/* Layover Mode entry point */}
        <Pressable style={styles.layoverBanner} onPress={() => setLayoverSheetOpen(true)}>
          <View style={styles.layoverBannerIcon}>
            <Plane size={18} color="#1565C0" />
          </View>
          <View style={styles.layoverBannerBody}>
            <Text style={styles.layoverBannerTitle}>{tr('posts.layoverMode')}</Text>
            <Text style={styles.layoverBannerSubText}>{tr('posts.planTimeStaySafeFindThingsDo')}</Text>
          </View>
        </Pressable>

        {/* Available Buddies in [City] — city-level buddy module shown below Layover banner */}
        {rentBuddyEnabled && activeCity && (
          <View style={styles.buddyModule}>
            {/* Module header */}
            <View style={styles.buddyModuleHead}>
              <View style={{ flex: 1 }}>
                <Text style={styles.buddyModuleTitle}>
                  {buddyAvailableCount && buddyAvailableCount > 0
                    ? tr('posts.availableBuddiesIn', { activeCity: activeCity ?? tr('posts.yourCity') })
                    : tr('posts.rentABuddyIn', { activeCity: activeCity ?? tr('posts.yourCity') })}
                </Text>
                <Text style={styles.buddyModuleCount}>
                  {buddyAvailableCount === undefined
                    ? tr('posts.checkingAvailability')
                    : buddyAvailableCount === null ? tr('posts.availabilityUnavailable')
                    : buddyAvailableCount > 0
                      ? tr('posts.localBuddiesAvailable')
                      : tr('posts.noBuddiesOnlineRightNowCheckBack', { activeCity })}
                </Text>
              </View>
              <Pressable onPress={() => router.push((buddySearch + '&mode=results') as any)}>
                <Text style={styles.buddyModuleViewAll}>{tr('posts.viewAll')}</Text>
              </Pressable>
            </View>
            {/* Top category chips */}
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.buddyCategoryRow}>
              {buddyCategories.map(([label, category]) => (
                <Pressable
                  key={category}
                  style={styles.buddyCategoryChip}
                  onPress={() => router.push(`${buddySearch}&category=${category}` as any)}
                >
                  <Text style={styles.buddyCategoryText}>{label}</Text>
                </Pressable>
              ))}
            </ScrollView>
            {/* Browse all buddies CTA */}
            <Pressable
              style={styles.buddyBrowseBtn}
              onPress={() => router.push(buddySearch as any)}
            >
              <Users size={16} color="#E53935" />
              <Text style={styles.buddyBrowseBtnText}>{tr('posts.browseLocalBuddiesIn', { activeCity })}</Text>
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
  planLinks: { flexDirection: 'row', flexWrap: 'wrap' },
  planLink: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: space.sm, alignSelf: 'flex-start', paddingHorizontal: space.lg, paddingVertical: space.md },
  planLinkText: { ...t.bodyStrong, color: color.ink, flexShrink: 1 },
  fitsHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, marginTop: space.lg, marginBottom: space.md, flexWrap: 'wrap' },
  sectionTitle: { ...t.title, color: color.ink, fontSize: 20 },
  insideBadge: { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: 999, paddingHorizontal: space.sm, paddingVertical: 3 },
  insideText: { ...t.small, color: color.deep, fontSize: 11, fontWeight: '600' },
  fitsStrip: { gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.sm },
  empty: { marginHorizontal: space.lg, padding: space.lg, borderRadius: 14, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  emptyTitle: { ...t.bodyStrong, color: color.ink },
  emptySub: { ...t.small, color: color.mute, marginTop: 4 },
  layoverBanner: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: space.lg, marginTop: space.lg, marginBottom: space.sm, backgroundColor: '#E3F2FD', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, borderWidth: 1, borderColor: '#BBDEFB' },
  layoverBannerIcon: { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#BBDEFB' },
  layoverBannerBody: { flex: 1, gap: 1 },
  layoverBannerTitle: { fontSize: 14, fontWeight: '700', color: '#0D47A1' },
  layoverBannerSubText: { fontSize: 12, fontWeight: '400', color: '#1565C0', opacity: 0.85 },
  /* Available Buddies in [City] module */
  buddyModule: { marginHorizontal: space.lg, marginTop: space.lg, backgroundColor: '#FFF5F5', borderRadius: 14, borderWidth: 1, borderColor: '#E5393530', padding: space.md, gap: space.sm },
  buddyModuleHead: { flexDirection: 'row', alignItems: 'flex-start' },
  buddyModuleTitle: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
  buddyModuleCount: { ...t.small, color: color.mute, fontSize: 11, marginTop: 1 },
  buddyModuleViewAll: { ...t.small, color: '#E53935', fontWeight: '700', fontSize: 12 },
  buddyCategoryRow: { gap: space.sm },
  buddyCategoryChip: { borderWidth: 1.5, borderColor: '#E53935', borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 5, backgroundColor: '#fff' },
  buddyCategoryText: { ...t.small, fontWeight: '700', color: '#E53935', fontSize: 11 },
  buddyBrowseBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#fff', borderWidth: 1.5, borderColor: '#E53935', borderRadius: 10, paddingVertical: 12 },
  buddyBrowseBtnText: { ...t.small, fontWeight: '700', color: '#E53935', fontSize: 13, flexShrink: 1, textAlign: 'center' },
  cityCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginTop: space.lg,
    marginBottom: space.sm,
    backgroundColor: color.signal + '10',
    borderWidth: 1,
    borderColor: color.signal + '40',
    borderRadius: 12,
    paddingHorizontal: space.md,
    paddingVertical: 14,
  },
  cityCtaText: { flex: 1, ...t.small, fontWeight: '600', color: color.signal, fontSize: 13, lineHeight: 18 },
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
