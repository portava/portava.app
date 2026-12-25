import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, Switch, RefreshControl, Alert, AppState,
} from 'react-native';
import { router } from 'expo-router';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { DarkTop } from '../../../src/components/ui/DarkPage.tsx';
import {
  Calendar, Star, TrendingUp, Shield, Bell, Clock,
  CheckCircle, Circle,
} from 'lucide-react-native'; import { ChevronRight, ArrowLeft } from '../../../src/components/icons/directional';
import {
  TravelCard, TravelSectionHeader, TravelLoadingState, TravelErrorState,
  TravelEmptyState, TravelButton,
} from '../../../src/components/primitives';
import { Stamp } from '../../../src/components/ui';
import { color, space, radius, type as t, shadow, avatar } from '../../../src/theme/tokens';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts'; import { splitIso } from '../../../src/lib/eventDateTime.ts';
import { countOf } from '../../../src/features/trips/shared/tripWords.ts';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyDashboardSummary, BuddyBooking, ChecklistItem } from '../../../src/services/rentABuddy';
import { bookingStatusLabel } from '../../../src/services/rentABuddyLifecycle';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote'; import { formatISODay } from '../../../src/lib/dateTime/formatters';
import { bookingErrorCopy, changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors'; import { LayoverSpecialistDeclaration } from '../../../src/components/layover/LayoverSpecialistDeclaration'; import { signedUsd } from '../../../src/lib/signedUsd'; import { formatDecimal, formatSpan, tr } from '../../../src/i18n/index.ts'; import { factsLine } from '../../../src/lib/factsLine';

function StatusBanner({ status }: { status: string }) {
  if (status === 'active') return null;
  const map: Record<string, { color: string; bg: string; label: string; sub: string }> = {
    pending: {
      color: color.warn, bg: '#FFF8ED',
      label: tr('buddyHost.applicationUnderReview'),
      sub: tr('buddyHost.ourTeamReviewingApplication35Days'),
    },
    under_review: {
      color: color.warn, bg: '#FFF8ED',
      label: tr('buddyHost.underReview'),
      sub: tr('buddyHost.yourProfileBeingReviewedQualitySafety'),
    },
    paused: {
      color: color.mute, bg: color.haze,
      label: tr('buddyHost.profilePaused'),
      sub: tr('buddyHost.yourProfileHiddenFromSearchToggleAvailable'),
    },
    limited: {
      color: color.warn, bg: '#FFF8ED',
      label: tr('buddyHost.limitedAccess'),
      sub: tr('buddyHost.someFeaturesRestrictedContactSupport'),
    },
    rejected: {
      color: '#C0392B', bg: '#FFF0EE',
      label: tr('buddyHost.applicationNotApproved'),
      sub: tr('buddyHost.yourApplicationNotApprovedTimeMayRe'),
    },
    suspended: {
      color: '#C0392B', bg: '#FFF0EE',
      label: tr('buddyHost.accountSuspended'),
      sub: tr('buddyHost.yourBuddyAccountHasBeenSuspendedContact'),
    },
  };
  const cfg = map[status] ?? map.pending;
  return (
    <View style={[banner.wrap, { backgroundColor: cfg.bg, borderStartColor: cfg.color }]}>
      <Text style={[banner.title, { color: cfg.color }]}>{cfg.label}</Text>
      <Text style={banner.sub}>{cfg.sub}</Text>
    </View>
  );
}

function StatCard({
  label, value, sub, icon: Icon, iconColor,
}: {
  label: string; value: string; sub?: string; icon: any; iconColor: string;
}) {
  return (
    <View style={stat.card}>
      <View style={[stat.iconWrap, { backgroundColor: iconColor + '22' }]}>
        <Icon size={18} color={iconColor} />
      </View>
      <Text style={stat.value}>{value}</Text>
      <Text style={stat.label}>{label}</Text>
      {sub ? <Text style={stat.sub}>{sub}</Text> : null}
    </View>
  );
}

function NavTile({ label, sub, onPress, badge }: { label: string; sub: string; onPress: () => void; badge?: number }) {
  return (
    <Pressable
      style={({ pressed }) => [tile.wrap, pressed && { opacity: 0.85 }]}
      onPress={onPress}
    >
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <Text style={tile.title}>{label}</Text>
          {badge != null && badge > 0 && (
            <View style={tile.badge}>
              <Text style={tile.badgeText}>{badge}</Text>
            </View>
          )}
        </View>
        <Text style={tile.sub}>{sub}</Text>
      </View>
      <ChevronRight size={16} color={color.mute} />
    </Pressable>
  );
}

function BookingCard({ booking: bk }: { booking: BuddyBooking }) {
  return (
    <TravelCard style={{ padding: space.md }} onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bk.id } })}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <View style={{ flexShrink: 1 }}>
          <Text style={s.bkDate}>{formatISODay(bk.bookingDate, { month: 'short', day: 'numeric', weekday: 'short' })}</Text>
          <Text style={s.bkCat}>{factsLine(buddyServiceName(bk.category), formatSpan(bk.durationH, 'hour'), countOf(bk.groupSize, 'person'))}</Text>
        </View>
        <View style={[s.statusPill, { backgroundColor: bk.status === 'scheduled' ? '#E8F5EE' : '#FFF8ED' }]}>
          <Text style={[s.statusText, { color: bk.status === 'scheduled' ? color.success : color.warn }]}>
            {bookingStatusLabel(bk.status).toUpperCase()}
          </Text>
        </View>
      </View>
      {bk.notes ? <Text style={s.bkNote} numberOfLines={2}>{bk.notes}</Text> : null}
    </TravelCard>
  );
}

export default function BuddyDashboard() {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<BuddyDashboardSummary | null>(null);
  const [requests, setRequests] = useState<BuddyBooking[]>([]);
  const [upcoming, setUpcoming] = useState<BuddyBooking[]>([]);
  const [availableNow, setAvailableNow] = useState(false);
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const loaded = useRef(false);
  // What could not be read: `all` is the dashboard shown from an earlier read, the others are parts that were never read.
  const [unread, setUnread] = useState({ all: false, requests: false, upcoming: false, checklist: false });
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [checklistComplete, setChecklistComplete] = useState(false);

  const hadRequests = useRef(false), hadSessions = useRef(false), hadChecklist = useRef(false);
  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    const [dashRes, reqRes, clRes, availRes, sesRes] = await Promise.all([
      rentABuddy.getBuddyDashboard(),
      rentABuddy.getDashboardRequests(),
      rentABuddy.getProfileChecklist(),
      rentABuddy.getDashboardAvailability(),
      rentABuddy.listMyBuddySessions(),
    ]);
    if (!silent) setLoading(false);
    if (dashRes.ok) {
      loaded.current = true;
      setSummary(dashRes.data);
    } else if (!loaded.current || !isTemporaryFailure(dashRes)) {
      setError(bookingErrorCopy(dashRes.error, tr('common.pleaseTryAgain')));
    }
    setUnread((was) => ({
      all: loaded.current && !dashRes.ok,
      requests: !reqRes.ok && (was.requests || !hadRequests.current), upcoming: !sesRes.ok && (was.upcoming || !hadSessions.current), checklist: !clRes.ok && (was.checklist || !hadChecklist.current),
    }));
    if (reqRes.ok) hadRequests.current = true;
    if (sesRes.ok) hadSessions.current = true;
    if (clRes.ok) hadChecklist.current = true;
    // Hydrate the header switch from the saved setting so it reflects reality.
    if (availRes.ok && availRes.data?.settings) {
      setAvailableNow(availRes.data.settings.availableNow === true);
    }
    if (reqRes.ok) {
      setRequests(reqRes.data.requests.slice(0, 3));
    }
    // What the Buddy accepted: the running session first, then the next days. One that never began stays "scheduled" for
    // good, so older days are left to "See all"; yesterday counts, for a late session begins after midnight.
    if (sesRes.ok) {
      const from = splitIso(new Date(Date.now() - 86_400_000).toISOString()).dateStr;
      setUpcoming([...sesRes.data.filter((b) => b.status === 'in_progress'), ...sesRes.data.filter((b) => b.status === 'scheduled' && b.bookingDate >= from)].slice(0, 3));
    }
    if (clRes.ok && clRes.data) {
      setChecklist(clRes.data.checklist);
      setChecklistComplete(clRes.data.allComplete);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useReadAfterLeaving(useCallback(() => { void load(true); }, [load]));

  // Resume: the request count and previews were read before the app went to the
  // background; a request may have closed meanwhile (the server only counts and
  // lists what the Buddy can still answer). Re-read silently when active again.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') void load(true); });
    return () => sub.remove();
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }, [load]);

  const unknown = loading || !summary; // then the page shows its header and a wheel, and nothing about the application
  const status = error || unknown ? '' : summary.profile?.status ?? 'pending';
  const isActive = status === 'active';

  // Non-active statuses get a status screen instead of the full dashboard
  if (status === 'pending') {
    return (
      <View style={[statusScreen.wrap, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <Text style={statusScreen.emoji}>⏳</Text>
        <Text style={statusScreen.title}>{tr('buddyHost.applicationUnderReview')}</Text>
        <Text style={statusScreen.body}>
          {tr('buddyHost.yourBuddyApplicationBeingReviewedOur')
}
        </Text>
        <TravelButton
          label={tr('common.back')}
          variant="secondary"
          onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/' as any)}
        />
      </View>
    );
  }

  if (status === 'rejected') {
    return (
      <View style={[statusScreen.wrap, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <Text style={statusScreen.emoji}>🚫</Text>
        <Text style={statusScreen.title}>{tr('buddyHost.applicationNotApproved')}</Text>
        <Text style={statusScreen.body}>
          {tr('buddyHost.unfortunatelyApplicationWasntApproved')
}
        </Text>
        <TravelButton
          label={tr('buddyHost.applyAgain')}
          variant="primary"
          onPress={() => router.push('/(rent-a-buddy)/become' as any)}
        />
        <TravelButton
          label={tr('buddyHost.viewGuidelines')}
          variant="secondary"
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/safety' as any)}
        />
        <TravelButton
          label={tr('common.back')}
          variant="ghost"
          onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/' as any)}
        />
      </View>
    );
  }

  if (status === 'suspended') {
    return (
      <View style={[statusScreen.wrap, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <Text style={statusScreen.emoji}>⛔</Text>
        <Text style={statusScreen.title}>{tr('buddyHost.accountSuspended')}</Text>
        <Text style={statusScreen.body}>
          {tr('buddyHost.yourBuddyAccountHasBeenSuspendedPlease')
}
        </Text>
        <TravelButton
          label={tr('buddyHost.contactSupport')}
          variant="primary"
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/safety' as any)}
        />
        <TravelButton
          label={tr('common.back')}
          variant="ghost"
          onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/' as any)}
        />
      </View>
    );
  }

  return (<View style={{ flex: 1 }}>
    <ScrollView
      style={s.scroll}
      contentContainerStyle={{ paddingBottom: insets.bottom + 48 }}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={color.signal} />}
    >
      {/* Header */}
      <View style={[s.header, { paddingTop: insets.top + space.md }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/' as any)} style={s.backBtn}>
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Stamp label={tr('buddyHost.buddyDashboard')} tone="onInk" rotate={-1} />
          <Text style={s.headerName} numberOfLines={1}>
            {(status && summary?.profile?.displayName) || tr('buddyHost.myDashboard')}
          </Text>
        </View>
        {status ? <View style={s.availRow}>
          <Text style={s.availLabel}>{tr('buddyHost.availableNow')}</Text>
          <Switch
            value={availableNow}
            onValueChange={async (v) => {
              // Persist to the real availability setting; revert on failure.
              setAvailableNow(v);
              const res = await rentABuddy.setAvailabilitySettings({ availableNow: v });
              if (!res.ok) {
                // Without an answer the switch shows what the server holds, where that can be read.
                const now = noReply(res) ? await rentABuddy.getDashboardAvailability() : null;
                const known = now?.ok && now.data.settings ? now.data.settings.availableNow === true : null;
                setAvailableNow(known ?? !v);
                Alert.alert(...changeNotice(res, tr('buddyHost.couldNotUpdate'), tr('common.pleaseTryAgain'), known === null ? undefined : tr('buddyHost.portavaDidNotAnswerSwitchReadAgain')));
              }
            }}
            trackColor={{ false: color.haze, true: color.success }}
            thumbColor={color.onInk}
          />
        </View> : null}
      </View>

      {error ? <View style={{ paddingTop: space.lg }}><TravelErrorState title={tr('buddyHost.couldntLoadDashboard')} sub={error} onRetry={() => load()} /></View>
        : unknown ? <TravelLoadingState label={tr('buddyHost.loadingYourDashboard')} />
        : <>
      <StaleNote show={unread.all} onRetry={() => { void load(true); }} />
      <StatusBanner status={status} />{summary?.profile ? <LayoverSpecialistDeclaration categories={summary.profile.categories ?? []} onSaved={() => { void load(true); }} /> : null}

      {/* Stats */}
      <View style={s.statsRow}>
        <StatCard
          label={tr('buddyHost.pendingRequests')}
          value={String(summary?.pendingRequests ?? 0)}
          icon={Bell}
          iconColor={color.signal}
        />
        <StatCard
          label={tr('buddyHost.upcomingBookings2')}
          value={String(summary?.upcomingBookings ?? 0)}
          icon={Calendar}
          iconColor={color.deep}
        />
        <StatCard
          label={tr('buddyHost.rating')}
          value={summary?.averageRating != null ? formatDecimal(summary.averageRating.toFixed(1)) : '—'}
          sub={tr('buddyHost.reviews', { count: summary?.reviewCount ?? 0 })}
          icon={Star}
          iconColor={color.warn}
        />
        <StatCard
          label={tr('buddyHost.estEarnings2')}
          value={summary?.totalEarningsUsd != null ? signedUsd(summary.totalEarningsUsd) : '—'}
          sub={summary?.totalEarningsUsd != null ? tr('buddyHost.allTimeAfterCommission') : tr('buddyHost.couldntBeTotalled')}
          icon={TrendingUp}
          iconColor={color.success}
        />
      </View>

      {/* Requests that wait for an answer */}
      <TravelSectionHeader
        title={tr('buddyHost.bookingRequests')}
        onAction={isActive ? () => router.push('/(rent-a-buddy)/buddy-dashboard/requests' as any) : undefined}
        actionLabel={tr('common.seeAll')}
      />
      {unread.requests ? (
        <TravelErrorState title={tr('buddyHost.couldntLoadYourRequests')} onRetry={() => { void load(true); }} />
      ) : requests.length === 0 ? (
        <TravelEmptyState
          title={tr('buddyHost.noOpenRequests')}
          sub={tr('buddyHost.newBookingRequestsWillAppearHere')}
        />
      ) : (
        <View style={s.cardList}>
          {requests.map((bk) => (
            <BookingCard key={bk.id} booking={bk} />
          ))}
        </View>
      )}

      {/* Accepted bookings */}
      <TravelSectionHeader
        title={tr('buddyHost.upcomingBookings2')}
        onAction={isActive ? () => router.push('/(rent-a-buddy)/buddy-dashboard/sessions' as any) : undefined}
        actionLabel={tr('common.seeAll')}
      />
      {unread.upcoming ? (
        <TravelErrorState title={tr('buddyHost.couldntLoadYourBookings')} onRetry={() => { void load(true); }} />
      ) : upcoming.length === 0 ? (
        <TravelEmptyState
          title={tr('buddyHost.noUpcomingBookings')}
          sub={tr('buddyHost.bookingsYouAcceptWillAppearHere')}
        />
      ) : (
        <View style={s.cardList}>
          {upcoming.map((bk) => (
            <BookingCard key={bk.id} booking={bk} />
          ))}
        </View>
      )}

      {/* Navigation tiles */}
      <TravelSectionHeader title={tr('buddyHost.manage')} />
      <View style={s.cardList}>
        <NavTile
          label={tr('buddyHost.experienceStudio')}
          sub={tr('buddyHost.draftPreviewSubmitVersionedExperiences')}
          onPress={()=>router.push('/(rent-a-buddy)/marketplace-tools?mode=studio' as any)}
        />
        <NavTile label={tr('buddyHost.nearbyRequestRadar')} sub={tr('buddyHost.chooseServiceRadiusHoursAlerts')} onPress={()=>router.push('/(rent-a-buddy)/marketplace-tools?mode=radar' as any)}/>
        <NavTile label={tr('buddyHost.privateInsights')} sub={tr('buddyHost.yourOffersServiceTimeLocalDemand')} onPress={()=>router.push('/(rent-a-buddy)/marketplace-tools?mode=insights' as any)}/>
        <NavTile label={tr('buddyHost.introductions')} sub={tr('buddyHost.reviewTravelerApprovedIntroductions')} onPress={()=>router.push('/(rent-a-buddy)/marketplace-tools?mode=introductions' as any)}/>
        <NavTile
          label={tr('buddyHost.bookingRequests')}
          sub={tr('buddyHost.reviewRespondIncomingBookings')}
          badge={summary?.pendingRequests ?? 0}
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/requests' as any)}
        />
        <NavTile
          label={tr('buddyHost.mySessions')}
          sub={tr('buddyHost.acceptedBookingsStartCompleteEachSession')}
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/sessions' as any)}
        />
        <NavTile
          label={tr('buddyHost.myOffers')}
          sub={tr('buddyHost.offersYouveSentSeeAnswersWithdrawPending')}
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/my-offers' as any)}
        />
        <NavTile
          label={tr('buddyHost.requestsInbox')}
          sub={tr('buddyHost.openTravellerRequestsMatchingProfile')}
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/requests-inbox' as any)}
        />
        <NavTile
          label={tr('buddyHost.availability')}
          sub={tr('buddyHost.setWeeklyScheduleBlockedDates')}
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/availability' as any)}
        />
        <NavTile
          label={tr('buddyHost.meetupSpot')}
          sub={tr('buddyHost.pinApproximateAreaWhereMeetTravellers')}
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/meetup-pin' as any)}
        />
        <NavTile
          label={tr('buddyHost.packages')}
          sub={tr('buddyHost.createManageServicePackages')}
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/packages' as any)}
        />
        <NavTile
          label={tr('buddyHost.addOns')}
          sub={tr('buddyHost.extrasTravellersCanAddAnyBooking')}
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/addons' as any)}
        />
        <NavTile
          label={tr('buddyHost.earnings')}
          sub={tr('buddyHost.trackEstimatedEarningsCashBalance')}
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/earnings' as any)}
        />
        <NavTile
          label={tr('buddyHost.safetyTools')}
          sub={tr('buddyHost.reportEndBookingEarlyEmergencyButton')}
          onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/safety' as any)}
        />
      </View>

      {/* Profile checklist */}
      <TravelSectionHeader
        title={checklistComplete ? tr('buddyHost.profileComplete') : tr('buddyHost.profileChecklist2')}
      />
      <TravelCard style={{ marginHorizontal: space.lg, marginBottom: space.xl }}>
        {checklist.length === 0 ? (
          <View style={cl.row}>
            {unread.checklist
              ? <Pressable accessibilityRole="button" onPress={() => { void load(true); }}><Text style={cl.label}>{tr('buddyHost.theChecklistCouldNotLoadedTryAgain')}</Text></Pressable>
              : <Text style={[cl.label, { color: color.mute }]}>{tr('buddyHost.loadingChecklist')}</Text>}
          </View>
        ) : (
          checklist.map((item, i) => (
            <View key={item.key} style={[cl.row, i < checklist.length - 1 && cl.divider]}>
              {item.done
                ? <CheckCircle size={18} color={color.success} />
                : <Circle size={18} color={color.haze} />}
              <Text style={[cl.label, item.done && cl.done]}>{item.label}</Text>
            </View>
          ))
        )}
      </TravelCard></>}
    </ScrollView><DarkTop /></View>
  );
}

const banner = StyleSheet.create({
  wrap: {
    marginHorizontal: space.lg, marginTop: space.lg,
    padding: space.lg, borderRadius: radius.md,
    borderStartWidth: 4,
  },
  title: { ...t.bodyStrong, marginBottom: 2 },
  sub: { ...t.small, color: color.mute, lineHeight: 17 },
});

const stat = StyleSheet.create({
  card: {
    flexBasis: '45%', flexGrow: 1, backgroundColor: color.paperRaised,
    borderRadius: radius.md, padding: space.md,
    alignItems: 'center', gap: 3,
    borderWidth: 1, borderColor: color.haze, ...shadow.card,
  },
  iconWrap: { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  value: { ...t.heading, color: color.ink, fontSize: 20 },
  label: { fontFamily: 'Courier', fontSize: 9, color: color.mute, letterSpacing: 1, textAlign: 'center' },
  sub: { ...t.small, color: color.mute, textAlign: 'center', fontSize: 11 },
});

const tile = StyleSheet.create({
  wrap: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: color.paperRaised,
    borderRadius: radius.md, padding: space.lg,
    borderWidth: 1, borderColor: color.haze, gap: space.md, ...shadow.card,
  },
  title: { ...t.bodyStrong, color: color.ink },
  sub: { ...t.small, color: color.mute, marginTop: 2 },
  badge: {
    minWidth: 20, height: 20, borderRadius: 10,
    backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5,
  },
  badgeText: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.onInk },
});

const cl = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, paddingHorizontal: space.lg },
  divider: { borderBottomWidth: 1, borderBottomColor: color.haze },
  label: { ...t.body, color: color.ink, flex: 1 },
  done: { color: color.mute, textDecorationLine: 'line-through' },
});

const statusScreen = StyleSheet.create({
  wrap: {
    flex: 1, backgroundColor: color.paper,
    alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: space.xl, gap: space.lg,
  },
  emoji: { fontSize: 56 },
  title: { ...t.heading, color: color.ink, textAlign: 'center' },
  body: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 22 },
});

const s = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: color.paper },
  header: {
    backgroundColor: color.ink, flexDirection: 'row',
    alignItems: 'flex-start', paddingHorizontal: space.lg, paddingBottom: space.xl, gap: space.md,
  },
  backBtn: { paddingTop: 2 },
  headerName: { ...t.heading, color: color.onInk, marginTop: space.xs },
  availRow: { alignItems: 'flex-end', gap: 4 },
  availLabel: { fontFamily: 'Courier', fontSize: 9, color: color.onInkMute, letterSpacing: 1 },
  statsRow: {
    flexDirection: 'row', flexWrap: 'wrap',
    paddingHorizontal: space.lg, marginTop: space.xl, gap: space.sm,
  },
  cardList: { paddingHorizontal: space.lg, gap: space.sm, marginBottom: space.sm },
  bkDate: { ...t.bodyStrong, color: color.ink },
  bkCat: { ...t.small, color: color.mute, marginTop: 2 },
  bkNote: { ...t.small, color: color.mute, marginTop: space.xs },
  statusPill: { paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.pill },
  statusText: { fontFamily: 'Courier', fontSize: 9, fontWeight: '700', letterSpacing: 0.5 },
});
