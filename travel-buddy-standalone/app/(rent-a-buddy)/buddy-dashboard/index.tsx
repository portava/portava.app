import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, RefreshControl, Alert, AppState, useWindowDimensions,
} from 'react-native';
import { router } from 'expo-router';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { useOnScreen } from '../../../src/hooks/useIsOnScreen.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Ban, BarChart3, CalendarCheck2, CalendarDays, Check, CircleSlash2, Handshake, Hourglass, Inbox, MapPin, Package, PauseCircle, Plus,
  Radar, Send, ShieldCheck, Sparkles, UserSearch, Wallet, type LucideIcon,
} from 'lucide-react-native';
import { brand, corner, voice } from '../../../src/theme/brand.ts';
import { icon } from '../../../src/theme/tokens.ts';
import { cityPhotoUri } from '../../../src/lib/visuals/cityPhotos.ts';
import { TravelErrorState } from '../../../src/components/primitives';
import { CityPhoto } from '../../../src/components/ui/CityPhoto.tsx';
import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import { TiltHeading } from '../../../src/components/ui/TiltHeading.tsx';
import { SettingsButton, SettingsSwitch } from '../../../src/components/settings/SettingsUI.tsx';
import { useHeroClock } from '../../../src/components/trips/PageHero.tsx';
import { useMinuteClock } from '../../../src/components/pulse/useMinuteClock.ts';
import { widthOf } from '../../../src/components/rentBuddy/widthOf.ts';
import { Big, Heading, PAD, column, lastWord, lineSize } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { AnswerPass } from '../../../src/components/buddyWork/AnswerPass.tsx';
import {
  TIME_IS_OVER, Slab, BookingPhotoPass, BookingRow, Figure, MessagePage, Nothing, QUIET, RoundBack, SeeAll, TimeLeft, WorkLink, WorkLoading, WorkTile, answerTime,
} from '../../../src/components/buddyWork/WorkKit.tsx';
import { splitIso } from '../../../src/lib/eventDateTime.ts';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyDashboardSummary, BuddyBooking, ChecklistItem } from '../../../src/services/rentABuddy';
import { bookingStatusLabel } from '../../../src/services/rentABuddyLifecycle';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { bookingErrorCopy, changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors'; import { LayoverSpecialistDeclaration } from '../../../src/components/layover/LayoverSpecialistDeclaration'; import { signedUsd } from '../../../src/lib/signedUsd';

interface StatusWords { icon: LucideIcon; label: string; sub: string }
const STATUS: Record<string, StatusWords> = {
  pending: {
    icon: Hourglass,
    label: 'Application under review',
    sub: 'Our team is reviewing your application (3 to 5 days). You\'ll be notified when approved.',
  },
  under_review: {
    icon: Hourglass,
    label: 'Under review',
    sub: 'Your profile is being reviewed for quality and safety. Almost there!',
  },
  paused: {
    icon: PauseCircle,
    label: 'Profile paused',
    sub: 'Your profile is hidden from search. Toggle "Available Now" or update your availability to resume.',
  },
  limited: {
    icon: CircleSlash2,
    label: 'Limited access',
    sub: 'Some features are restricted. Contact support if you believe this is an error.',
  },
  rejected: {
    icon: Ban,
    label: 'Application not approved',
    sub: 'Your application was not approved. You can apply again.',
  },
  suspended: {
    icon: Ban,
    label: 'Account suspended',
    sub: 'Your Buddy account has been suspended. Contact support for assistance.',
  },
};
const statusWords = (status: string): StatusWords => STATUS[status] ?? STATUS.pending!;

/** What holds the Buddy back, said before everything else on the page. */
function StatusBanner({ status }: { status: string }) {
  if (status === 'active') return null;
  const { icon: Icon, label, sub } = statusWords(status);
  return (
    <View style={s.banner}>
      <Icon size={25} strokeWidth={2.2} color={brand.ink} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={s.bannerTitle}>{label}</Text>
        <Text style={s.bannerSub}>{sub}</Text>
      </View>
    </View>
  );
}

const go = (path: string) => () => router.push(path as any);
const DASHBOARD = '/(rent-a-buddy)/buddy-dashboard';
const openBooking = (id: string) => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id } });
const leave = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/' as any));

export default function BuddyDashboard() {
  const insets = useSafeAreaInsets(), { fontScale, width: windowWidth } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const clock = useHeroClock(undefined, insets.top), now = useMinuteClock(useOnScreen());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<BuddyDashboardSummary | null>(null);
  const [requests, setRequests] = useState<BuddyBooking[]>([]);
  const [upcoming, setUpcoming] = useState<BuddyBooking[]>([]);
  const [availableNow, setAvailableNow] = useState(false);
  const [availableKnown, setAvailableKnown] = useState(false); // the saved choice was read, or set here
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
      setError(bookingErrorCopy(dashRes.error, 'Please try again.'));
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
    if (availRes.ok) setAvailableKnown(true);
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
      <MessagePage icon={Hourglass} title="Application under review" onBack={leave}
        body="Your Buddy application is being reviewed by our team. This usually takes 3 to 5 business days. We'll notify you as soon as a decision is made." />
    );
  }

  if (status === 'rejected') {
    return (
      <MessagePage icon={Ban} title="Application not approved" onBack={leave}
        body="Unfortunately your application wasn't approved at this time. Review our Buddy guidelines. You can apply again.">
        <SettingsButton tone="main" label="Apply again" onPress={go('/(rent-a-buddy)/become')} />
        <SettingsButton tone="quiet" label="View guidelines" onPress={go(`${DASHBOARD}/safety`)} />
      </MessagePage>
    );
  }

  if (status === 'suspended') {
    return (
      <MessagePage icon={Ban} title="Account suspended" onBack={leave}
        body="Your Buddy account has been suspended. Please contact support for more information and next steps.">
        <SettingsButton tone="main" label="Contact support" onPress={go(`${DASHBOARD}/safety`)} />
      </MessagePage>
    );
  }

  // The headline is the first answer of the page: is this Buddy available, and if the profile holds them back, how.
  // It does not answer what could not be read.
  const said = !status || (isActive && !availableKnown) ? { lead: 'My', accent: 'Dashboard' }
    : isActive ? { lead: availableNow ? 'Available' : 'Not available', accent: 'now' } : lastWord(statusWords(status).label);
  // The switch turns one headline into the other: both are as large as the longer one allows.
  const size = lineSize(isActive ? ['Not available'] : [...(said.lead ?? '').split(' '), said.accent], width - 2 * PAD, fontScale, 66, 34);
  const city = summary?.profile?.city, photo = !status ? null : cityPhotoUri(city) ? { city } : { scene: 'friends' as const };
  // The screen can outlive the time for an answer. A request that is over keeps its row, and offers no answer.
  const first = requests.find((r) => answerTime(r.answerBy, now) !== TIME_IS_OVER), others = requests.filter((r) => r !== first), [next, ...later] = upcoming;

  const setAvailable = async (v: boolean) => {
    // Persist to the real availability setting; revert on failure.
    setAvailableNow(v);
    const res = await rentABuddy.setAvailabilitySettings({ availableNow: v });
    if (res.ok) setAvailableKnown(true);
    else {
      // Without an answer the switch shows what the server holds, where that can be read.
      const now = noReply(res) ? await rentABuddy.getDashboardAvailability() : null;
      const known = now?.ok && now.data.settings ? now.data.settings.availableNow === true : null;
      setAvailableNow(known ?? !v);
      if (known !== null) setAvailableKnown(true);
      Alert.alert(...changeNotice(res, 'Could not update', 'Please try again.', known === null ? undefined : 'Rumazi did not answer. The switch was read again and shows what is saved now.'));
    }
  };

  const checklistPart = (
    <Slab title={checklistComplete ? 'Profile complete' : 'Profile checklist'} style={s.checklist}>
      {checklist.length === 0 ? (
        unread.checklist
          ? <Pressable accessibilityRole="button" onPress={() => { void load(true); }} style={s.checkRow}><Text style={s.checkText}>The checklist could not be loaded. Try again</Text></Pressable>
          : <Text style={[s.checkText, { color: QUIET }]}>Loading checklist…</Text>
      ) : (
        checklist.map((item) => (
          <View key={item.key} accessible accessibilityLabel={`${item.label}, ${item.done ? 'done' : 'not done yet'}`} style={s.checkRow}>
            <View style={[s.checkMark, item.done && s.checkMarkOn]}>{item.done ? <Check size={15} strokeWidth={3.2} color={brand.ink} /> : null}</View>
            <Text style={[s.checkText, item.done && s.checkDone]}>{item.label}</Text>
          </View>
        ))
      )}
    </Slab>
  );

  return (<View style={s.page}>
    <FrontStatusBar style={clock.past ? 'dark' : 'light'} />
    <ScrollView
      style={s.page}
      contentContainerStyle={{ paddingBottom: insets.bottom + 48 }}
      showsVerticalScrollIndicator={false}
      onScroll={clock.onScroll} scrollEventThrottle={32}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
    >
      {/* Who, whether they are available, and the switch that changes it */}
      <View style={s.hero} onLayout={clock.onHeroLayout}>
        {photo ? <CityPhoto {...photo} shade="hero" style={StyleSheet.absoluteFill} width={1000} height={1000} /> : null}
        <View style={[column, s.heroIn, { paddingTop: insets.top + 10 }]} onLayout={widthOf(setWidth)}>
          <View style={s.heroTop}>
            <RoundBack onPress={leave} />
            {status ? (
              <View style={{ flex: 1 }}>
                <Text style={s.name} numberOfLines={1}>{summary?.profile?.displayName || 'My Dashboard'}</Text>
                <Text style={s.nameSub}>Buddy dashboard</Text>
              </View>
            ) : null}
          </View>
          <View style={[s.heroWords, status ? s.heroRoom : null]}>
            <TiltHeading key={said.accent} lead={said.lead} accent={said.accent} size={size} color={brand.paper} />
            {status ? (
              <View style={s.switchBar}>
                <View style={{ flex: 1 }}>
                  <Text style={s.switchTitle}>Available Now</Text>
                  <Text style={s.switchSub}>{availableKnown ? 'Show travelers you can meet today' : 'Your saved choice could not be loaded'}</Text>
                </View>
                <SettingsSwitch accessibilityLabel="Available Now" value={availableNow} onValueChange={setAvailable} />
              </View>
            ) : null}
          </View>
        </View>
      </View>

      {error ? <View style={[column, { paddingTop: 20 }]}><TravelErrorState title="Couldn't load dashboard" sub={error} onRetry={() => load()} /></View>
        : unknown ? <WorkLoading label="Loading your dashboard…" />
        : <View style={column}>
      <StaleNote show={unread.all} onRetry={() => { void load(true); }} />
      <StatusBanner status={status} />

      <View style={s.figures}>
        <Figure label="Pending requests" value={String(summary?.pendingRequests ?? 0)} />
        <Figure label="Upcoming bookings" value={String(summary?.upcomingBookings ?? 0)} />
        <Figure label="Rating" value={summary?.averageRating != null ? summary.averageRating.toFixed(1) : 'New'} sub={`${summary?.reviewCount ?? 0} reviews`} />
      </View>

      {/* Requests that wait for an answer */}
      <View style={s.part}>
        <Heading style={s.oneRow} right={isActive ? <SeeAll name="See all booking requests" onPress={go(`${DASHBOARD}/requests`)} /> : undefined}>Booking requests</Heading>
        {unread.requests ? (
          <TravelErrorState title="Couldn't load your requests" onRetry={() => { void load(true); }} />
        ) : !requests.length ? (
          <Nothing icon={Inbox} title="No open requests" sub="New booking requests will appear here." />
        ) : (
          <>
            {first ? <AnswerPass booking={first} now={now} onOpen={() => openBooking(first.id)} onAnswer={go(`${DASHBOARD}/requests`)}
              onDecline={() => router.push({ pathname: `${DASHBOARD}/requests` as any, params: { decline: first.id } })} /> : null}
            {others.map((bk) => (
              <View key={bk.id}>
                <BookingRow booking={bk} tone="orange" onPress={() => openBooking(bk.id)} />
                <View style={s.rowTime}><TimeLeft dark time={answerTime(bk.answerBy, now)} /></View>
              </View>
            ))}
          </>
        )}
      </View>

      {/* Accepted bookings */}
      <View style={s.part}>
        <Heading style={s.oneRow} right={isActive ? <SeeAll name="See all upcoming bookings" onPress={go(`${DASHBOARD}/sessions`)} /> : undefined}>Upcoming bookings</Heading>
        {unread.upcoming ? (
          <TravelErrorState title="Couldn't load your bookings" onRetry={() => { void load(true); }} />
        ) : !next ? (
          <Nothing icon={CalendarCheck2} title="No upcoming bookings" sub="Bookings you accept will appear here." />
        ) : (
          <>
            <BookingPhotoPass booking={next} about={next.city === city ? 'service' : undefined} status={bookingStatusLabel(next.status)} onPress={() => openBooking(next.id)} />
            {later.map((bk) => <BookingRow key={bk.id} booking={bk} status={bookingStatusLabel(bk.status)} onPress={() => openBooking(bk.id)} />)}
          </>
        )}
      </View>

      {/* What it came to */}
      <View style={s.money}>
        <Text style={s.moneyLabel}>Est. earnings</Text>
        {summary?.totalEarningsUsd != null ? (
          <>
            <Big most={78} inset={2 * (PAD + 12)} style={s.moneySum}>{signedUsd(summary.totalEarningsUsd)}</Big>
            <Text style={s.moneySub}>All time · after commission</Text>
          </>
        ) : <Text style={s.moneyNone}>{"Couldn't be totalled"}</Text>}
        <SettingsButton tone="paper" icon={Wallet} label="See earnings" onPress={go(`${DASHBOARD}/earnings`)} style={{ marginTop: 12 }} />
      </View>

      {checklistComplete ? null : checklistPart}

      {/* The ways on */}
      <View style={s.part}>
        <Heading>Manage</Heading>
        <View style={s.tiles}>
          <WorkTile icon={Inbox} tone="ink" label="Booking requests" sub="Review and respond to incoming bookings" badge={summary?.pendingRequests ?? 0} onPress={go(`${DASHBOARD}/requests`)} />
          <WorkTile icon={CalendarCheck2} tone="tint" label="My sessions" sub="Accepted bookings. Start and complete each session" onPress={go(`${DASHBOARD}/sessions`)} />
          <WorkTile icon={UserSearch} label="Requests Inbox" sub="Open traveler requests matching your profile. Send offers" onPress={go(`${DASHBOARD}/requests-inbox`)} />
          <WorkTile icon={Send} label="My offers" sub="Offers you've sent. See answers, withdraw pending ones" onPress={go(`${DASHBOARD}/my-offers`)} />
        </View>
      </View>
      <View style={s.part}>
        <Heading>What you offer</Heading>
        <View>
          <WorkLink icon={CalendarDays} label="Availability" sub="Set your weekly schedule and blocked dates" onPress={go(`${DASHBOARD}/availability`)} />
          <WorkLink icon={Package} label="Packages" sub="Create and manage your service packages" onPress={go(`${DASHBOARD}/packages`)} />
          <WorkLink icon={Plus} label="Add-ons" sub="Extras travelers can add to any booking" onPress={go(`${DASHBOARD}/addons`)} />
          <WorkLink icon={MapPin} label="Meetup spot" sub="Pin the approximate area where you meet travelers" onPress={go(`${DASHBOARD}/meetup-pin`)} />
          <WorkLink icon={Sparkles} label="Experience Studio" sub="Draft, preview and submit versioned experiences" onPress={go('/(rent-a-buddy)/marketplace-tools?mode=studio')} />
        </View>
        {summary?.profile ? <View style={s.layover}><LayoverSpecialistDeclaration categories={summary.profile.categories ?? []} onSaved={() => { void load(true); }} /></View> : null}
      </View>
      <View style={s.part}>
        <Heading>Reach and safety</Heading>
        <View>
          <WorkLink icon={ShieldCheck} label="Safety tools" sub="Report, end booking early, emergency button" onPress={go(`${DASHBOARD}/safety`)} />
          <WorkLink icon={Radar} label="Nearby request Radar" sub="Choose your service radius, hours and alerts" onPress={go('/(rent-a-buddy)/marketplace-tools?mode=radar')} />
          <WorkLink icon={BarChart3} label="Private insights" sub="Your offers, service time and local demand" onPress={go('/(rent-a-buddy)/marketplace-tools?mode=insights')} />
          <WorkLink icon={Handshake} label="Introductions" sub="Review traveler-approved introductions" onPress={go('/(rent-a-buddy)/marketplace-tools?mode=introductions')} />
          <WorkLink icon={Wallet} label="Earnings" sub="Track estimated earnings and cash balance" onPress={go(`${DASHBOARD}/earnings`)} />
        </View>
      </View>

      {checklistComplete ? checklistPart : null}</View>}
    </ScrollView>
    {/* The page itself never runs under the clock: only the photograph does. */}
    {clock.past ? <View pointerEvents="none" style={[s.clockGround, { height: insets.top }]} /> : null}
  </View>
  );
}

const s = StyleSheet.create({
  // The round button stays beside its heading, the words take a second line instead.
  oneRow: { flexWrap: 'nowrap' },
  page: { flex: 1, backgroundColor: brand.paper },
  clockGround: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: brand.paper },
  checklist: { marginTop: 42, marginHorizontal: 12, gap: 14 },
  part: { marginTop: 42, paddingHorizontal: PAD, gap: 14 },

  hero: { overflow: 'hidden', borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, backgroundColor: brand.ink },
  heroIn: { paddingHorizontal: PAD, paddingBottom: PAD },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  name: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.paper },
  nameSub: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.paper },
  heroWords: { paddingTop: 34, gap: 16 },
  heroRoom: { paddingTop: 96 },
  switchBar: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 74, borderRadius: corner.tile, paddingLeft: 19, paddingRight: 17, paddingVertical: 12, backgroundColor: brand.paper },
  switchTitle: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  switchSub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: QUIET },

  banner: { flexDirection: 'row', gap: 14, marginHorizontal: PAD, marginTop: 20, borderRadius: corner.tile, padding: 18, backgroundColor: brand.tint },
  bannerTitle: { ...voice.card, color: brand.ink },
  bannerSub: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.ink },

  figures: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, paddingHorizontal: PAD, paddingTop: 30 },
  rowTime: { marginLeft: 80, marginTop: 2, marginBottom: 8 },

  money: { marginTop: 42, marginHorizontal: 12, borderRadius: corner.card, padding: PAD, backgroundColor: brand.ink },
  moneyLabel: { ...voice.card, color: brand.paper },
  moneySum: { color: brand.accent, fontVariant: ['tabular-nums'], marginTop: 10 },
  moneySub: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk, marginTop: 2 },
  moneyNone: { ...voice.section, color: brand.paper, marginTop: 10 },

  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  layover: { borderRadius: corner.tile, padding: 4, backgroundColor: brand.soft },

  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 44 },
  checkMark: { width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2, borderWidth: 2, borderColor: '#8A8A92', alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  checkMarkOn: { borderColor: brand.orange, backgroundColor: brand.orange },
  checkText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  checkDone: { fontWeight: '500', color: QUIET, textDecorationLine: 'line-through' },
});
