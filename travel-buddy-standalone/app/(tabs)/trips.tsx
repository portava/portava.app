import { useTripWindowClock } from '../../src/hooks/useTripWindowClock.ts'; import { showAlert } from '../../src/lib/showAlert.ts';
import { tripWindowEnded } from '../../src/lib/tripCalendar.ts';
import React, { useState, useCallback } from 'react';
import Animated from 'react-native-reanimated';
import { useCollapsingHeader } from '../../src/hooks/useCollapsingHeader';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { useLayoverAwareBottomInset } from '../../src/hooks/useBottomInset';
import { postCompassFrontloadEvent } from '../../src/services/compass';
import {
  View, Text, ScrollView, Pressable,
  ActivityIndicator, StyleSheet, Alert, RefreshControl, Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import EventsTabScreen from './events';
import { NotificationBell } from '../../src/components/NotificationBell';
import { ArrowRight, Check, PlaneTakeoff, Plus, Ticket, Users, X } from 'lucide-react-native';
import { LayoverModeSheet } from '../../src/components/layover/LayoverModeSheet';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { useSession } from '../../src/context/SessionContext';
import { useMyTrips, usePendingTripInvites } from '../../src/hooks/useBackend';
import { useUnreadCounts } from '../../src/hooks/useMessaging';
import { brand, corner, displayText, TILT_DEG, voice } from '../../src/theme/brand';
import { wordGrowth } from '../../src/theme/textRoom';
import { avatar } from '../../src/theme/tokens';
import { acceptTripInvite, declineTripInvite, type TripInvite } from '../../src/services/trips';
import { addEventToTrip, getEvent } from '../../src/services/events';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { classifyInviteAcceptError } from '../../src/lib/inviteCardGoneHandler';
import { formatTripDateRange } from '../../src/lib/tripDateFormat';
import { todayIn, tripDayCount } from '../../src/lib/tripDayCount.ts'; import { tripStage } from '../../src/components/trip/tripChapters';
import { cityPhotoUri } from '../../src/lib/visuals/cityPhotos.ts';
import { useScreenTiming } from '../../src/hooks/useScreenTiming'; import { useIsOnScreen } from '../../src/hooks/useIsOnScreen.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { _clearSnapshot } from '../../src/hooks/snapshotCacheUtils';
import { CachedImage } from '../../src/components/CachedImage';
import { AvatarImage } from '../../src/components/ui/DisplayMediaImage';
import { useBlockedIds } from '../../src/context/BlockedIdsContext';
import { TripPass, TripPassSkeleton, sceneFor } from '../../src/components/trips/TripPass';
import { PageHero, useHeroClock } from '../../src/components/trips/PageHero';
import { TripsTabs, type TripsTab } from '../../src/components/trips/TripsTabs';
import { CityPhoto } from '../../src/components/ui/CityPhoto';
import { TicketTear } from '../../src/components/ui/Ticket';
import { PhotoShade } from '../../src/components/events/PhotoShade';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar';
import { errorCopy } from '../../src/lib/errorCopy.ts'; import { knownIdentityText } from '../../src/lib/identityLine.ts';

/** How far the words of the two tiles may grow: "get-togethers" and "Meetups" stay whole on a phone of 360. */
const TILE_WORDS = wordGrowth('Meetups Layover', voice.card.fontSize, 124), TILE_LINES = wordGrowth('get\u2011togethers', 13.5, 124);

/** The two other plans of this page, side by side over the lower edge of the photograph. */
function MeetupsShortcut({ count }: { count: number }) {
  const label = count > 9 ? '9+' : count > 0 ? String(count) : null;
  return (
    <Pressable
      style={({ pressed }) => [styles.tile, styles.meetups, pressed && styles.pressed]}
      onPress={() => router.push('/meetups' as any)}
      accessibilityLabel={count > 0 ? `Meetups, ${count} upcoming` : 'Meetups'} accessibilityHint="View and plan get-togethers"
      accessibilityRole="button"
    >
      <CityPhoto scene="coffee" shade="even" width={560} height={400} style={StyleSheet.absoluteFill} />
      <View style={styles.tileTop}>
        <Users size={25} strokeWidth={2.1} color={brand.paper} />
        {label ? (
          <View style={styles.meetupsBadge}>
            <Text style={styles.meetupsBadgeText}>{label}</Text>
          </View>
        ) : null}
      </View>
      <View>
        <Text maxFontSizeMultiplier={TILE_WORDS} style={[styles.tileTitle, styles.light]}>Meetups</Text>
        <Text maxFontSizeMultiplier={TILE_LINES} style={[styles.tileSub, styles.light]}>{'View and plan get\u2011togethers'}</Text>
      </View>
    </Pressable>
  );
}

function InviteCard({ invite, onDone, isCurrent }: { invite: TripInvite; onDone: () => void; isCurrent: () => boolean }) {
  const submitting = React.useRef(false);
  const mounted = React.useRef(true);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const current = () => mounted.current && isCurrent(); const isOnScreen = useIsOnScreen();
  const [busy, setBusy] = React.useState<'accept' | 'decline' | null>(null);
  const [tripGone, setTripGone] = React.useState(false);
  const [inviteCoverErr, setInviteCoverErr] = React.useState(false);
  const { blockedIds, blockerIds } = useBlockedIds();

  async function handle(action: 'accept' | 'decline') {
    if (!current() || submitting.current) return;
    if (!invite.invitationRevision) {
      showAlert('Refresh invitations', 'Pull down to refresh before responding.');
      return;
    }
    submitting.current = true;
    setBusy(action);
    try {
      if (action === 'accept') {
        await acceptTripInvite(invite.tripId, invite.invitationRevision, current);
        if (!current()) return;
        onDone();
        if (isOnScreen()) router.push(`/trip/${invite.tripId}` as any); // the answer can come when the person is on another tab
      } else {
        await declineTripInvite(invite.tripId, invite.invitationRevision, current);
        if (!current()) return;
        onDone();
      }
    } catch (e: unknown) {
      if (!current()) return;
      submitting.current = false;
      if (action === 'accept' && classifyInviteAcceptError(e) === 'gone') {
        setTripGone(true);
        setBusy(null);
      } else {
        // The server's own sentence says why, where it has one.
        showAlert(action === 'accept' ? 'Invitation not accepted' : 'Invitation not declined', errorCopy(e, 'Something went wrong. Please try again.')); // it can come up over another page
        setBusy(null);
      }
    }
  }

  const dateStr = formatTripDateRange(invite.startDate, invite.endDate);

  const destination = invite.destinationCountry
    ? `${invite.destinationCity}, ${invite.destinationCountry}`
    : invite.destinationCity;
  const company = [
    invite.memberCount != null && `${invite.memberCount} member${invite.memberCount !== 1 ? 's' : ''}`,
    invite.visibility === 'public' ? 'Public'
      : invite.visibility === 'buddies' ? 'Buddies only'
      : invite.visibility === 'invite' ? 'Invite only'
      : invite.visibility === 'private' ? 'Private'
      : null,
  ].filter(Boolean).join(' · ');
  const cover = invite.coverUrl && !inviteCoverErr ? invite.coverUrl : null;

  return (
    <View style={styles.inviteCard}>
      <CityPhoto {...(cover ? {} : cityPhotoUri(invite.destinationCity) ? { city: invite.destinationCity } : { scene: sceneFor(invite.tripId) })}
        shade={cover ? 'none' : 'foot'} width={900} height={560} style={styles.inviteCover}>
        {cover ? (
          <>
            <CachedImage source={{ uri: cover }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setInviteCoverErr(true)} />
            <PhotoShade shade="foot" />
          </>
        ) : null}
        <Pressable accessibilityRole="button"
          style={styles.inviteInviterRow}
          onPress={() => {
            if (!invite.inviter?.handle) return;
            const isBlocked = blockedIds.has(invite.inviter.id) || blockerIds.has(invite.inviter.id);
            if (isBlocked) return;
            router.push(`/u/${invite.inviter.handle}` as any);
          }}
          disabled={!invite.inviter?.handle}
        >
          <AvatarImage
            uri={invite.inviter?.avatarUrl}
            user={{ displayName: invite.inviter?.name, handle: invite.inviter?.handle }}
            size={avatar.s28}
            bg={brand.ink}
            style={styles.inviterAvatar}
          />
          <Text style={styles.inviterLabel} numberOfLines={2}>
            <Text style={styles.inviterName}>{knownIdentityText(invite.inviter) ?? 'Someone'}</Text>
            {' invited you'}
          </Text>
        </Pressable>
        <Text style={styles.inviteTitle} numberOfLines={3}>{invite.tripTitle}</Text>
      </CityPhoto>
      <TicketTear ground={brand.paper} line="#7E2414" />
      <View style={styles.inviteStub}>
        <View>
          <Text style={styles.inviteDates}>{dateStr.replace(' – ', ' to ')}</Text>
          <Text style={styles.inviteMetaText}>{destination}</Text>
          {company ? <Text style={styles.inviteMetaText}>{company}</Text> : null}
        </View>
        {tripGone ? (
          <Text style={styles.inviteGoneText}>This trip is no longer active.</Text>
        ) : (
          <View style={styles.inviteActions}>
            <Pressable
              style={({ pressed }) => [styles.inviteBtn, styles.inviteBtnAccept, busy !== null && styles.waiting, pressed && styles.pressed]}
              onPress={() => { void handle('accept'); }}
              disabled={busy !== null}
              accessibilityLabel="Accept trip invite" accessibilityState={{ busy: busy === 'accept' }}
              accessibilityRole="button"
            >
              {busy === 'accept'
                ? <ActivityIndicator size={18} color={brand.paper} />
                : <Check size={18} strokeWidth={2.4} color={brand.paper} />}
              <Text style={[styles.inviteBtnText, styles.light]}>Accept</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [styles.inviteBtn, styles.inviteBtnDecline, busy !== null && styles.waiting, pressed && styles.pressed]}
              onPress={() => { void handle('decline'); }}
              disabled={busy !== null}
              accessibilityLabel="Decline trip invite" accessibilityState={{ busy: busy === 'decline' }}
              accessibilityRole="button"
            >
              {busy === 'decline'
                ? <ActivityIndicator size={18} color={brand.ink} />
                : <X size={18} strokeWidth={2.4} color={brand.ink} />}
              <Text style={styles.inviteBtnText}>Decline</Text>
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}

function PendingInvitesSection({ onAccepted, inbox }: {
  onAccepted: () => void;
  inbox: ReturnType<typeof usePendingTripInvites>;
}) {
  'use no memo'; const { invites, reload, error, isCurrent } = inbox;

  const now = useTripWindowClock(invites);
  const currentInvites = invites.filter(invite => !tripWindowEnded(invite, now));
  if (error) return <View style={styles.notice}>
    <Text style={styles.noticeTitle}>{error}</Text>
    <Pressable accessibilityRole="button" onPress={reload} style={({ pressed }) => [styles.smallButton, pressed && styles.pressed]}>
      <Text style={[styles.button, styles.light]}>Try again</Text>
    </Pressable>
  </View>;
  if (!currentInvites.length) return null;

  async function handleDone() {
    await reload();
    if (isCurrent()) onAccepted();
  }

  return (
    <View style={styles.inviteSection}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>Trip Invites</Text>
      {currentInvites.map((inv) => (
        <InviteCard key={inv.invitationRevision ?? inv.tripId} invite={inv} isCurrent={isCurrent} onDone={handleDone} />
      ))}
    </View>
  );
}

function TripsScreen() {
  const { configured, isAuthed, userId } = useSession();
  const live = configured && isAuthed;
  const { data: realTrips, loading, error, reload } = useMyTrips({ enabled: live });
  const inbox = usePendingTripInvites(live);
  const { meetups: meetupCount } = useUnreadCounts();
  const [layoverOpen, setLayoverOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TripsTab>('trips');

  // "Add event to trip" mode — entered when the event detail screen pushes
  // /trips?addEventId=…; the user picks a trip and we attach the event to it.
  const { addEventId, menuResponse } = useLocalSearchParams<{
    addEventId?: string; menuResponse?: string;
  }>();
  type Selection = { id: string; response?: string };
  const [addTarget, setAddTarget] = useState<Selection | null>(null);
  const [preview, setPreview] = useState<{ target: Selection; title: string | null } | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  React.useEffect(() => {
    if (addEventId == null) return;
    // Consume once so returning to this tab cannot revive a cancelled selection.
    router.setParams({ addEventId: undefined, addEventTitle: undefined, menuResponse: undefined });
    if (live && typeof addEventId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(addEventId)) {
      setActiveTab('trips');
      setAddTarget({ id: addEventId, response: typeof menuResponse === 'string' ? menuResponse : undefined });
    } else {
      setAddTarget(null);
    }
  }, [addEventId, menuResponse, live]);

  // Do not copy event names into the URL or trust a title supplied by a link.
  const revision = React.useRef(0);
  usePrivateFocusEffect(useCallback(() => {
    const current = ++revision.current;
    const isCurrent = () => current === revision.current;
    if (addTarget && live) {
      void getEvent(addTarget.id, addTarget.response, { isCurrent }).catch(() => null).then(result => {
        if (!isCurrent()) return;
        const event = result?.ok ? result.data : null;
        const allowed = event?.id === addTarget.id && !('locked' in event && event.locked) &&
          !('isPrivate' in event && event.isPrivate) && typeof event.title === 'string';
        setPreview({ target: addTarget, title: allowed ? event.title.trim() || 'Event' : null });
      });
    }
    return () => {
      revision.current++;
      setPreview(null);
    };
  }, [addTarget, live]));
  const eventTitle = preview?.target === addTarget ? preview.title : undefined;

  const addingEvent = React.useRef(false);
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const handlePickTripForEvent = useCallback(async (tripId: string) => {
    if (!addTarget || !eventTitle || addingEvent.current) return;
    const current = revision.current;
    addingEvent.current = true;
    setAddBusy(true);
    try {
      const res = await addEventToTrip(addTarget.id, tripId, addTarget.response);
      if (current !== revision.current) return;
      if (res.ok && res.data?.tripId === tripId && res.data.planItemId) {
        const title = eventTitle;
        const message = res.data.alreadyAdded
          ? `“${title}” is already on this trip’s plan.`
          : `“${title}” was added to this trip’s plan.`;
        const viewPlan = () => {
          if (mounted.current) router.push(`/plan/${encodeURIComponent(tripId)}`);
        };
        setAddTarget(null);
        // react-native-web's Alert.alert is a no-op — without this branch the
        // add silently succeeds with zero visible feedback (looks "broken")
        // on web. window.confirm gives the same View trip / Done choice.
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          if (window.confirm(`${message}\n\nView plan?`)) {
            viewPlan();
          }
        } else {
          Alert.alert('Trip plan', message, [
            { text: 'View plan', onPress: viewPlan },
            { text: 'Done', style: 'cancel' },
          ]);
        }
      } else {
        const msg = errorCopy(res.message, 'Please try again.');
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          window.alert(`Could not add event\n\n${msg}`);
        } else {
          showAlert('Could not add event', msg);
        }
      }
    } finally {
      addingEvent.current = false;
      setAddBusy(false);
    }
  }, [addTarget, eventTitle]);
  const insets = useSafeAreaInsets();
  const bottomInset = useLayoverAwareBottomInset();
  const navScrollHandler = useNavBarScrollHandler();
  const { largeHeaderStyle, compactBarStyle, compactBarInteractive } = useCollapsingHeader();
  const { markFirstContent, epoch } = useScreenTiming('Trips');

  // Membership can change between sessions. Retire this viewer's legacy copy
  // without reading it. Only the current /trips/me response can supply cards.
  React.useEffect(() => {
    if (live && userId) _clearSnapshot(AsyncStorage, 'trips', userId);
  }, [live, userId]);
  const now = useTripWindowClock(realTrips);
  const displayTrips = realTrips.filter(trip => !tripWindowEnded(trip, now));

  useFocusEffect(useCallback(() => {
    postCompassFrontloadEvent({ eventType: 'navigation', screen: 'trips' }).catch(() => {});
  }, []));

  React.useEffect(() => {
    if (realTrips.length) markFirstContent();
  }, [epoch, realTrips.length, markFirstContent]);

  // The trip the page opens with: the one on now, or the one that starts first.
  const next = [...displayTrips].sort((a, b) => String(a.startDate ?? '~').localeCompare(String(b.startDate ?? '~')))[0];
  const today = todayIn(next?.timezone, now);
  const onNow = !!next && tripStage(next.status, next.startDate, today) === 'during';
  const toGo = next && !onNow ? daysToGo(next.startDate, today) : null;
  const nextCity: string | null = next?.destinationCity || null;

  const { onScroll, onHeroLayout, past } = useHeroClock(navScrollHandler, insets.top);
  const [tabsHeight, setTabsHeight] = useState(54);

  return (
    <View style={{ flex: 1, backgroundColor: brand.paper }}>
      {activeTab === 'trips' ? (
        <>
          <FrontStatusBar style={past && !compactBarInteractive ? 'dark' : 'light'} />
          {/* Compact sticky bar — fades in as the large AppHeader scrolls away */}
          <Animated.View
            style={[styles.compactBar, { paddingTop: insets.top }, compactBarStyle, { pointerEvents: compactBarInteractive ? 'auto' : 'none' }, !compactBarInteractive && styles.compactBarAway]}
          >
            <View style={styles.compactBarInner}>
              <Text style={styles.compactBarTitle}>Trips</Text>
              <View style={styles.compactBarActions}>
                <NotificationBell style={styles.compactBarBtn} tint={brand.paper} />
                <Pressable accessibilityRole="button"
                  style={styles.compactBarBtn}
                  onPress={() => router.push('/trip/new')}
                  accessibilityLabel="New trip"
                >
                  <Plus size={22} strokeWidth={2.2} color={brand.paper} />
                </Pressable>
              </View>
            </View>
          </Animated.View>
          <ScrollView
            onScroll={onScroll}
            scrollEventThrottle={16}
            contentContainerStyle={{ paddingBottom: bottomInset }}
            refreshControl={
              <RefreshControl
                refreshing={loading && displayTrips.length > 0}
                onRefresh={() => { void reload(); void inbox.reload(); }}
                tintColor={brand.orange}
              />
            }
          >
            <PageHero
              city={cityPhotoUri(nextCity) ? nextCity : undefined}
              scene={cityPhotoUri(nextCity) ? undefined : 'wing'}
              lead={!nextCity ? 'Pack your' : onNow ? 'Enjoy' : 'Next stop'}
              accent={nextCity ?? 'bags'}
              overlap
              onLayout={onHeroLayout}
              top={
                <>
                  <AppHeader
                    variant="primary"
                    onPhoto
                    title="Trips"
                    animatedStyle={largeHeaderStyle}
                    rightActions={[
                      { icon: <NotificationBell style={styles.tool} tint={brand.paper} />, accessibilityLabel: 'Notifications' },
                      { icon: <View style={styles.tool}><Plus size={23} strokeWidth={2.2} color={brand.paper} /></View>, onPress: () => router.push('/trip/new'), accessibilityLabel: 'New trip' },
                    ]}
                  />
                  {/* Trips | Events */}
                  <TripsTabs active={activeTab} onChange={setActiveTab} />
                </>
              }
            >
              {toGo ? <Text style={styles.toGo}>{toGo}</Text> : null}
            </PageHero>

            {/* Trip content */}
            <View style={styles.tiles}>
              <MeetupsShortcut count={meetupCount} />

              {/* Layover Mode quick-access */}
              <Pressable accessibilityRole="button" accessibilityLabel="Layover Mode" accessibilityHint="Find things to do before your next flight."
                style={({ pressed }) => [styles.tile, styles.layover, pressed && styles.pressed]} onPress={() => setLayoverOpen(true)}>
                <PlaneTakeoff size={26} strokeWidth={2.1} color={brand.ink} />
                <View>
                  <Text maxFontSizeMultiplier={TILE_WORDS} style={styles.tileTitle}>Layover Mode</Text>
                  <Text maxFontSizeMultiplier={TILE_LINES} style={styles.tileSub}>Find things to do before your next flight.</Text>
                </View>
              </Pressable>
            </View>

            <View style={styles.content}>
              {live && <PendingInvitesSection inbox={inbox} onAccepted={reload} />}
              {live && addTarget && (
                <View style={styles.addBanner}>
                  <View style={styles.addWords}>
                    <Text style={styles.addBannerTitle} numberOfLines={3}>
                      {eventTitle === undefined ? 'Checking event…' : eventTitle === null ? 'Event unavailable' : `Add “${eventTitle}” to a trip`}
                    </Text>
                    {eventTitle ? <Text style={styles.addBannerSub}>Tap one of your trips below to add it.</Text> : null}
                    {eventTitle === null && <Pressable accessibilityRole="button" onPress={() => setAddTarget({ ...addTarget })} style={({ pressed }) => [styles.smallButton, styles.onInk, pressed && styles.pressed]}>
                      <Text style={styles.button}>Try again</Text>
                    </Pressable>}
                  </View>
                  {addBusy
                    ? <ActivityIndicator accessible accessibilityLabel="Adding the event" size="small" color={brand.accent} style={styles.addClose} />
                    : (
                      <Pressable accessibilityRole="button" onPress={() => setAddTarget(null)} accessibilityLabel="Cancel adding event" style={styles.addClose}>
                        <X size={21} strokeWidth={2.2} color={brand.paper} />
                      </Pressable>
                    )}
                </View>
              )}
              {live ? (
                addTarget && !eventTitle ? null : <LiveTrips
                  trips={displayTrips}
                  shownTrip={next?.id}
                  loading={loading && displayTrips.length === 0}
                  error={error}
                  onRetry={reload}
                  onPickTrip={addTarget ? handlePickTripForEvent : undefined}
                />
              ) : (
                <FirstPass
                  title="Sign in to see your trips"
                  action="Sign in"
                  onPress={() => router.push('/(auth)/sign-in' as any)}
                />
              )}
              <Pressable accessibilityRole="button" style={({ pressed }) => [styles.newTrip, live && displayTrips.length > 0 && styles.newTripMain, pressed && styles.pressed]} onPress={() => router.push('/trip/new')}>
                <Plus size={21} strokeWidth={2.4} color={brand.ink} />
                <Text style={styles.button}>Start a new trip</Text>
              </Pressable>
            </View>
          </ScrollView>

          <LayoverModeSheet
            visible={layoverOpen}
            onClose={() => setLayoverOpen(false)}
          />
        </>
      ) : (
        <>
          {/* The tabs float over the photograph of the events, so that both pages have them at hand all the way down. */}
          <EventsTabScreen topInset={insets.top + 8 + tabsHeight} />
          <View style={[styles.floatingTabs, { top: insets.top + 8 }]} pointerEvents="box-none" onLayout={event => setTabsHeight(event.nativeEvent.layout.height)}>
            <TripsTabs active={activeTab} onChange={setActiveTab} floating />
          </View>
        </>
      )}
    </View>
  );
}

/** "12 days to go", the same count as on the page of the trip. */
function daysToGo(startDate: string | null | undefined, today: string): string | null {
  const { words } = tripDayCount(startDate, null, today);
  return words === 'Tomorrow' ? 'It starts tomorrow' : words === 'Today' ? 'It starts today' : words;
}

function TripCardItem({ tr, tall, cityShown, onPickTrip }: { tr: any; tall?: boolean; cityShown?: boolean; onPickTrip?: (tripId: string) => void }) {
  return (
    <TripPass
      id={tr.id}
      title={tr.title}
      destinationCity={tr.destinationCity}
      destinationCountry={tr.destinationCountry ?? null}
      startDate={tr.startDate ?? null}
      endDate={tr.endDate ?? null}
      timezone={tr.timezone ?? null}
      status={tr.status}
      coverUrl={tr.coverUrl ?? null}
      tall={tall}
      cityShown={cityShown}
      onPress={() => (onPickTrip ? onPickTrip(tr.id) : router.push(`/trip/${tr.id}`))}
    />
  );
}

/** The pass that is not written yet: what stands here until there is a trip to show. */
function FirstPass({ title, sub, action, onPress }: { title: string; sub?: string; action: string; onPress: () => void }) {
  return (
    <View style={styles.firstPass}>
      <CityPhoto scene="coast" shade="foot" width={900} height={900} style={styles.firstPhoto}>
        <Text accessibilityRole="header" style={styles.firstTitle}>{title}</Text>
        {sub ? <Text style={styles.firstSub}>{sub}</Text> : null}
      </CityPhoto>
      <TicketTear ground={brand.paper} line="#5A5A62" />
      <View style={styles.firstStub}>
        <View style={styles.firstTicket} pointerEvents="none"><Ticket size={104} strokeWidth={1.4} color={brand.inkLine} /></View>
        <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.mainButton, pressed && styles.pressed]}>
          <Text style={styles.button}>{action}</Text>
          <ArrowRight size={19} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
      </View>
    </View>
  );
}

function LiveTrips({ trips, shownTrip, loading, error, onRetry, onPickTrip }: { trips: any[]; /** The trip whose city stands over the page. */ shownTrip?: string; loading: boolean; error: string | null; onRetry: () => void; onPickTrip?: (tripId: string) => void }) {
  if (loading) {
    return (
      <>
        <TripPassSkeleton tall />
        <TripPassSkeleton />
        <TripPassSkeleton />
      </>
    );
  }
  // A browser cannot be pulled, so the way to read again is a button.
  if (error) return (
    <View style={styles.notice}>
      <Text style={styles.noticeTitle}>Couldn't load your trips</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Try loading your trips again" onPress={onRetry} style={({ pressed }) => [styles.smallButton, pressed && styles.pressed]}>
        <Text style={[styles.button, styles.light]}>Try again</Text>
      </Pressable>
    </View>
  );
  if (!trips.length) {
    return (
      <FirstPass
        title="No trips yet"
        sub="Create your first trip to start planning, saving places, and meeting travelers."
        action="Plan your first trip"
        onPress={() => router.push('/trip/new')}
      />
    );
  }
  return (
    <>
      {trips.map((tr, at) => (
        <TripCardItem key={tr.id} tr={tr} tall={at === 0} cityShown={tr.id === shownTrip} onPickTrip={onPickTrip} />
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
  light: { color: brand.paper },
  button: { ...voice.button, color: brand.ink, flexShrink: 1 },
  tool: {
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, padding: 0,
    alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.42)',
  },
  // ── Compact sticky bar ────────────────────────────────────────────────────
  compactBar: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10, backgroundColor: brand.ink },
  // In a browser a transparent button can still be reached with the Tab key and is still read aloud.
  compactBarAway: Platform.select({ web: { visibility: 'hidden' } as object, default: {} }),
  compactBarInner: { minHeight: 52, flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 12 },
  compactBarTitle: { ...voice.card, color: brand.paper, flex: 1 },
  compactBarActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  compactBarBtn: { width: 44, height: 44, padding: 0, alignItems: 'center', justifyContent: 'center' },
  floatingTabs: { position: 'absolute', left: 0, right: 0, zIndex: 10 },

  toGo: { ...voice.card, color: brand.paper },

  // ── Meetups and Layover Mode ──────────────────────────────────────────────
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginHorizontal: 16, marginTop: -30 },
  tile: { flexGrow: 1, flexShrink: 1, flexBasis: 140, minHeight: 138, justifyContent: 'space-between', gap: 14, padding: 16, borderRadius: corner.tile, overflow: 'hidden' },
  tileTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tileTitle: { ...voice.card, color: brand.ink },
  tileSub: { fontSize: 13.5, lineHeight: 18, fontWeight: '500', letterSpacing: -0.2, color: brand.ink, marginTop: 2 },
  meetups: { backgroundColor: brand.ink },
  layover: { backgroundColor: brand.tint },
  meetupsBadge: { minWidth: 26, borderRadius: 13, paddingHorizontal: 8, paddingVertical: 4, alignItems: 'center', backgroundColor: brand.orange },
  meetupsBadgeText: { ...voice.print, fontWeight: '800', color: brand.ink, fontVariant: ['tabular-nums'] },

  content: { paddingHorizontal: 16, paddingTop: 20, gap: 14 },
  sectionTitle: { ...voice.section, color: brand.ink, marginHorizontal: 4, marginTop: 8 },

  // ── An event waiting for a trip ───────────────────────────────────────────
  addBanner: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingLeft: 20, paddingRight: 8, paddingVertical: 12, borderRadius: corner.ticket, backgroundColor: brand.ink },
  addWords: { flex: 1, gap: 6, paddingVertical: 8 },
  addBannerTitle: { ...voice.card, color: brand.paper },
  addBannerSub: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.onInk },
  addClose: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },

  notice: { gap: 14, padding: 22, borderRadius: corner.ticket, backgroundColor: brand.soft, alignItems: 'flex-start' },
  noticeTitle: { ...voice.card, color: brand.ink },
  smallButton: { minHeight: 46, justifyContent: 'center', borderRadius: 23, paddingHorizontal: 20, paddingVertical: 11, marginTop: 6, alignSelf: 'flex-start', backgroundColor: brand.ink },
  onInk: { backgroundColor: brand.paper },

  // ── Before the first trip ─────────────────────────────────────────────────
  firstPass: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  firstPhoto: { minHeight: 290, justifyContent: 'flex-end', gap: 8, paddingHorizontal: 22, paddingTop: 120, paddingBottom: 12 },
  firstTitle: { ...displayText(38), lineHeight: 40, color: brand.paper },
  firstSub: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.paper },
  firstStub: { overflow: 'hidden', paddingHorizontal: 20, paddingTop: 2, paddingBottom: 22, alignItems: 'flex-start' },
  firstTicket: { position: 'absolute', right: -14, bottom: -22, transform: [{ rotate: TILT_DEG }] },
  mainButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 54, borderRadius: 27, paddingHorizontal: 26, paddingVertical: 14, backgroundColor: brand.orange },

  newTrip: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 56, borderRadius: 28, paddingHorizontal: 24, paddingVertical: 15, backgroundColor: brand.soft },
  newTripMain: { backgroundColor: brand.orange },

  // ── Invitations ───────────────────────────────────────────────────────────
  inviteSection: { gap: 14 },
  inviteCard: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.orange },
  inviteCover: { minHeight: 208, justifyContent: 'flex-end', gap: 6, paddingHorizontal: 20, paddingTop: 62, paddingBottom: 10 },
  inviteInviterRow: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44 },
  inviterAvatar: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2 },
  inviterLabel: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.paper, flex: 1 },
  inviterName: { fontWeight: '700' },
  inviteTitle: { ...voice.section, color: brand.paper },
  inviteStub: { gap: 16, paddingHorizontal: 20, paddingTop: 2, paddingBottom: 20 },
  inviteDates: { ...voice.section, color: brand.ink },
  inviteMetaText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  inviteActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  inviteGoneText: { ...voice.button, color: brand.ink },
  inviteBtn: { flexGrow: 1, flexBasis: 120, minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 18, paddingVertical: 13, borderRadius: 26 },
  inviteBtnAccept: { backgroundColor: brand.ink },
  inviteBtnDecline: { backgroundColor: 'rgba(255,255,255,0.34)' },
  inviteBtnText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  waiting: { opacity: 0.7 },
});

export default function Trips() {
  const scope = usePrivateSurfaceKey();
  return (
    <ScreenErrorBoundary>
      <TripsScreen key={scope} />
    </ScreenErrorBoundary>
  );
}
