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
import {
  Plus, Users, CalendarDays, MapPin, CalendarClock,
  ChevronRight, Check, X, Plane, Briefcase,
} from 'lucide-react-native';
import { LayoverModeSheet } from '../../src/components/layover/LayoverModeSheet';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { Stamp } from '../../src/components/ui';
import { useSession } from '../../src/context/SessionContext';
import { useMyTrips, usePendingTripInvites } from '../../src/hooks/useBackend';
import { useUnreadCounts } from '../../src/hooks/useMessaging';
import { color, space, radius, type as t, shadow, avatar, icon } from '../../src/theme/tokens';
import { acceptTripInvite, declineTripInvite, type TripInvite } from '../../src/services/trips';
import { addEventToTrip, getEvent } from '../../src/services/events';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { classifyInviteAcceptError } from '../../src/lib/inviteCardGoneHandler';
import { formatTripDateRange } from '../../src/lib/tripDateFormat';
import { useScreenTiming } from '../../src/hooks/useScreenTiming'; import { useIsOnScreen } from '../../src/hooks/useIsOnScreen.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { _clearSnapshot } from '../../src/hooks/snapshotCacheUtils';
import { CachedImage } from '../../src/components/CachedImage';
import { AvatarImage } from '../../src/components/ui/DisplayMediaImage';
import { useBlockedIds } from '../../src/context/BlockedIdsContext';
import { TripCard } from '../../src/components/cards/TripCard';
import { TripCardSkeleton } from '../../src/components/loading/TripCardSkeleton';
import { EmptyState } from '../../src/components/ui/EmptyState'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { knownIdentityText } from '../../src/lib/identityLine.ts';
import { SmallButton } from '../../src/components/ui/SmallButton.tsx';

function MeetupsShortcut({ count }: { count: number }) {
  const label = count > 9 ? '9+' : count > 0 ? String(count) : null;
  return (
    <Pressable
      style={styles.meetupsCard}
      onPress={() => router.push('/meetups' as any)}
      accessibilityLabel={count > 0 ? `Meetups — ${count} upcoming` : 'Meetups'} accessibilityHint="View and plan get-togethers"
      accessibilityRole="button"
    >
      <View>
        <View style={styles.meetupsIcon}>
          <CalendarClock size={18} color={color.onInk} />
        </View>
        {label ? (
          <View style={styles.meetupsBadge}>
            <Text style={styles.meetupsBadgeText}>{label}</Text>
          </View>
        ) : null}
      </View>
      <View style={styles.meetupsText}>
        <Text style={styles.meetupsTitle}>Meetups</Text>
        <Text style={styles.meetupsSub}>View and plan get-togethers</Text>
      </View>
      <ChevronRight size={18} color={color.mute} />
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

  return (
    <View style={styles.inviteCard}>
      {invite.coverUrl && !inviteCoverErr ? (
        <CachedImage source={{ uri: invite.coverUrl }} style={styles.inviteCover} resizeMode="cover" onError={() => setInviteCoverErr(true)} />
      ) : (
        <View style={[styles.inviteCover, styles.inviteCoverPlaceholder]}>
          <MapPin size={22} color={color.onInk} />
        </View>
      )}
      <View style={styles.inviteBody}>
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
            size={20}
            style={styles.inviterAvatar}
          />
          <Text style={styles.inviterLabel} numberOfLines={1}>
            <Text style={styles.inviterName}>{knownIdentityText(invite.inviter) ?? 'Someone'}</Text>
            {' invited you'}
          </Text>
        </Pressable>
        <Text style={styles.inviteTitle} numberOfLines={1}>{invite.tripTitle}</Text>
        <View style={styles.inviteMeta}>
          <MapPin size={12} color={color.mute} />
          <Text style={styles.inviteMetaText} numberOfLines={1}>{destination}</Text>
        </View>
        <View style={styles.inviteMeta}>
          <CalendarDays size={12} color={color.mute} />
          <Text style={styles.inviteMetaText}>{dateStr}</Text>
        </View>
        {(invite.visibility || invite.memberCount != null) && (
          <View style={styles.inviteMeta}>
            <Users size={12} color={color.mute} />
            <Text style={styles.inviteMetaText} numberOfLines={1}>
              {invite.memberCount != null ? `${invite.memberCount} member${invite.memberCount !== 1 ? 's' : ''}` : ''}
              {invite.memberCount != null && invite.visibility ? ' · ' : ''}
              {invite.visibility === 'public' ? 'Public'
                : invite.visibility === 'buddies' ? 'Buddies only'
                : invite.visibility === 'invite' ? 'Invite only'
                : invite.visibility === 'private' ? 'Private'
                : ''}
            </Text>
          </View>
        )}
        {tripGone ? (
          <View style={styles.inviteGoneBanner}>
            <X size={14} color={color.mute} />
            <Text style={styles.inviteGoneText}>This trip is no longer active.</Text>
          </View>
        ) : (
          <View style={styles.inviteActions}>
            <Pressable
              style={[styles.inviteBtn, styles.inviteBtnDecline]}
              onPress={() => { void handle('decline'); }}
              disabled={busy !== null}
              accessibilityLabel="Decline trip invite" accessibilityState={{ busy: busy === 'decline' }}
              accessibilityRole="button"
            >
              {busy === 'decline'
                ? <ActivityIndicator size={14} color={color.mute} />
                : <X size={14} color={color.mute} />}
              <Text style={styles.inviteBtnDeclineText}>Decline</Text>
            </Pressable>
            <Pressable
              style={[styles.inviteBtn, styles.inviteBtnAccept]}
              onPress={() => { void handle('accept'); }}
              disabled={busy !== null}
              accessibilityLabel="Accept trip invite" accessibilityState={{ busy: busy === 'accept' }}
              accessibilityRole="button"
            >
              {busy === 'accept'
                ? <ActivityIndicator size={14} color={color.onInk} />
                : <Check size={14} color={color.onInk} />}
              <Text style={styles.inviteBtnAcceptText}>Accept</Text>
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
  if (error) return <View style={{ gap: space.sm, padding: space.lg }}>
    <Text style={{ color: color.ink }}>{error}</Text>
    <SmallButton label="Try again" onPress={reload} />
  </View>;
  if (!currentInvites.length) return null;

  async function handleDone() {
    await reload();
    if (isCurrent()) onAccepted();
  }

  return (
    <View style={styles.inviteSection}>
      <Text style={styles.inviteSectionTitle}>Trip Invites</Text>
      {currentInvites.map((inv) => (
        <InviteCard key={inv.invitationRevision ?? inv.tripId} invite={inv} isCurrent={isCurrent} onDone={handleDone} />
      ))}
    </View>
  );
}

type TripsTab = 'trips' | 'events';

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

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      {activeTab === 'trips' ? (
        <>
          {/* Compact sticky bar — fades in as the large AppHeader scrolls away */}
          <Animated.View
            style={[styles.compactBar, { paddingTop: insets.top }, compactBarStyle, { pointerEvents: compactBarInteractive ? 'auto' : 'none' }]}
          >
            <View style={styles.compactBarInner}>
              <Text style={styles.compactBarTitle}>Trips</Text>
              <View style={styles.compactBarActions}>
                <NotificationBell />
                <Pressable accessibilityRole="button"
                  style={styles.compactBarBtn}
                  onPress={() => router.push('/trip/new')}
                  accessibilityLabel="New trip"
                  hitSlop={8}
                >
                  <Plus size={20} color={color.ink} />
                </Pressable>
              </View>
            </View>
          </Animated.View>
          <ScrollView
            onScroll={navScrollHandler}
            scrollEventThrottle={16}
            contentContainerStyle={{ paddingBottom: bottomInset }}
            refreshControl={
              <RefreshControl
                refreshing={loading && displayTrips.length > 0}
                onRefresh={() => { void reload(); void inbox.reload(); }}
                tintColor={color.signal}
              />
            }
          >
            <AppHeader
              variant="primary"
              title="Trips"
              animatedStyle={largeHeaderStyle}
              rightActions={[
                { icon: <NotificationBell />, accessibilityLabel: 'Notifications' },
                { icon: <Plus size={22} color={color.ink} />, onPress: () => router.push('/trip/new'), accessibilityLabel: 'New trip' },
              ]}
            />

            {/* Segmented tab control — Trips | Events */}
            <View style={styles.segControl}>
              {(['trips', 'events'] as const).map((tab) => (
                <Pressable
                  key={tab}
                  style={[styles.segBtn, activeTab === tab && styles.segBtnActive]}
                  onPress={() => setActiveTab(tab)}
                  accessibilityLabel={tab === 'trips' ? 'Trips' : 'Events'}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: activeTab === tab }}
                >
                  <Text style={[styles.segLabel, activeTab === tab && styles.segLabelActive]}>
                    {tab === 'trips' ? 'Trips' : 'Events'}
                  </Text>
                </Pressable>
              ))}
            </View>

            {/* Trip content */}
            <View style={{ padding: space.lg, gap: space.lg }}>
              <MeetupsShortcut count={meetupCount} />

              {/* Layover Mode quick-access banner */}
              <Pressable accessibilityRole="button" style={styles.layoverBanner} onPress={() => setLayoverOpen(true)}>
                <View style={styles.layoverBannerIcon}>
                  <Plane size={18} color="#1565C0" />
                </View>
                <View style={styles.layoverBannerBody}>
                  <Text style={styles.layoverBannerTitle}>Layover Mode</Text>
                  <Text style={styles.layoverBannerSub}>Plan your time, stay safe, find things to do →</Text>
                </View>
              </Pressable>

              {live && <PendingInvitesSection inbox={inbox} onAccepted={reload} />}
              {live && addTarget && (
                <View style={styles.addBanner}>
                  <Briefcase size={16} color={color.signal} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.addBannerTitle} numberOfLines={1}>
                      {eventTitle === undefined ? 'Checking event…' : eventTitle === null ? 'Event unavailable' : `Add “${eventTitle}” to a trip`}
                    </Text>
                    {eventTitle ? <Text style={styles.addBannerSub}>Tap one of your trips below to add it.</Text> : null}
                    {eventTitle === null && <Pressable accessibilityRole="button" onPress={() => setAddTarget({ ...addTarget })}>
                      <Text style={styles.addBannerSub}>Try again</Text>
                    </Pressable>}
                  </View>
                  {addBusy
                    ? <ActivityIndicator accessible accessibilityLabel="Adding the event" size="small" color={color.signal} />
                    : (
                      <Pressable accessibilityRole="button" onPress={() => setAddTarget(null)} hitSlop={14} accessibilityLabel="Cancel adding event">
                        <X size={16} color={color.mute} />
                      </Pressable>
                    )}
                </View>
              )}
              {live ? (
                addTarget && !eventTitle ? null : <LiveTrips
                  trips={displayTrips}
                  loading={loading && displayTrips.length === 0}
                  error={error}
                  onPickTrip={addTarget ? handlePickTripForEvent : undefined}
                />
              ) : (
                <Pressable accessibilityRole="button" style={styles.signInCta} onPress={() => router.push('/(auth)/sign-in' as any)}>
                  <Text style={styles.signInCtaTitle}>Sign in to see your trips</Text>
                  <Text style={styles.signInCtaSub}>Log or plan a trip, track destinations, and share your travel story.</Text>
                </Pressable>
              )}
              <Pressable accessibilityRole="button" style={styles.empty} onPress={() => router.push('/trip/new')}>
                <Plus size={20} color={color.deep} />
                <Text style={styles.emptyText}>Start a new trip</Text>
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
          {/* segControl stays visible for navigation between tabs */}
          <View style={{ paddingTop: insets.top }}>
            <View style={styles.segControl}>
              {(['trips', 'events'] as const).map((tab) => (
                <Pressable
                  key={tab}
                  style={[styles.segBtn, activeTab === tab && styles.segBtnActive]}
                  onPress={() => setActiveTab(tab)}
                  accessibilityLabel={tab === 'trips' ? 'Trips' : 'Events'}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: activeTab === tab }}
                >
                  <Text style={[styles.segLabel, activeTab === tab && styles.segLabelActive]}>
                    {tab === 'trips' ? 'Trips' : 'Events'}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
          {/* Offset the EventsTabScreen's own paddingTop: insets.top so it sits
              flush under our segmented control, not behind the status bar again. */}
          <View style={{ flex: 1, marginTop: -insets.top }}>
            <EventsTabScreen />
          </View>
        </>
      )}
    </View>
  );
}

function TripCardItem({ tr, onPickTrip }: { tr: any; onPickTrip?: (tripId: string) => void }) {
  return (
    <TripCard
      id={tr.id}
      title={tr.title}
      destinationCity={tr.destinationCity}
      destinationCountry={tr.destinationCountry ?? null}
      startDate={tr.startDate ?? null}
      endDate={tr.endDate ?? null}
      timezone={tr.timezone ?? null}
      status={tr.status}
      coverUrl={tr.coverUrl ?? null}
      onPress={() => (onPickTrip ? onPickTrip(tr.id) : router.push(`/trip/${tr.id}`))}
    />
  );
}

function LiveTrips({ trips, loading, error, onPickTrip }: { trips: any[]; loading: boolean; error: string | null; onPickTrip?: (tripId: string) => void }) {
  if (loading) {
    return (
      <>
        <TripCardSkeleton />
        <TripCardSkeleton />
        <TripCardSkeleton />
      </>
    );
  }
  if (error) return <View style={styles.state}><Text style={styles.stateText}>Couldn't load your trips. Pull to retry.</Text></View>;
  if (!trips.length) {
    return (
      <EmptyState
        icon={MapPin}
        title="No trips yet"
        description="Create your first trip to start planning, saving places, and meeting travelers."
        primaryAction={{ label: 'Plan your first trip', onPress: () => router.push('/trip/new') }}
      />
    );
  }
  return (
    <>
      {trips.map((tr) => (
        <TripCardItem key={tr.id} tr={tr} onPickTrip={onPickTrip} />
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  // ── Compact sticky bar ────────────────────────────────────────────────────
  compactBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    backgroundColor: color.paper,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.haze,
  },
  compactBarInner: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
  },
  compactBarTitle: { fontSize: 18, fontWeight: '700', color: color.ink, flex: 1, letterSpacing: -0.3 },
  compactBarActions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  compactBarBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  addBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.signal,
    backgroundColor: color.paperRaised,
  },
  addBannerTitle: { ...t.small, fontWeight: '700', color: color.ink },
  addBannerSub: { ...t.small, color: color.mute },
  signInCta: {
    alignItems: 'center',
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.lg,
    padding: space.xl,
    gap: space.sm,
  },
  signInCtaTitle: { ...t.bodyStrong, color: color.ink, fontSize: 15, textAlign: 'center' },
  signInCtaSub: { ...t.small, color: color.mute, textAlign: 'center', lineHeight: 18 },
  newBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: color.ink, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill },
  newBtnText: { ...t.small, fontWeight: '700', color: color.onInk },
  meetupsCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    padding: space.md,
    ...shadow.card,
    borderWidth: 1,
    borderColor: color.haze,
  },
  meetupsIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: color.deep,
    alignItems: 'center',
    justifyContent: 'center',
  },
  meetupsText: {
    flex: 1,
    gap: 2,
  },
  meetupsTitle: {
    ...t.bodyStrong,
    color: color.ink,
    fontWeight: '700',
  },
  meetupsSub: {
    ...t.small,
    color: color.mute,
  },
  meetupsBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: color.signal,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  meetupsBadgeText: {
    color: '#fff',
    fontSize: 9,
    fontWeight: '700',
    lineHeight: 11,
  },
  card: { backgroundColor: color.paperRaised, borderRadius: radius.lg, overflow: 'hidden', ...shadow.card },
  cover: { width: '100%', height: 150, backgroundColor: color.haze },
  coverFallback: { backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center', gap: 6 },
  coverFallbackText: { fontFamily: 'Courier', fontSize: 11, fontWeight: '700', color: color.onInk, letterSpacing: 0.5, maxWidth: '70%', textAlign: 'center' },
  body: { padding: space.lg, gap: space.sm },
  stampRow: { flexDirection: 'row', gap: space.sm },
  title: { ...t.title, color: color.ink },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  meta: { ...t.small, color: color.mute },
  empty: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.xl, borderRadius: radius.lg, borderWidth: 1.5, borderColor: color.haze, borderStyle: 'dashed' },
  emptyText: { ...t.body, color: color.deep, fontWeight: '600' },
  state: { padding: space.xxl, alignItems: 'center' },
  stateText: { ...t.small, color: color.mute },
  bigEmpty: { alignItems: 'center', gap: space.sm, padding: space.xxl, backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze },
  bigEmptyTitle: { ...t.title, color: color.ink, fontSize: 18 },
  bigEmptySub: { ...t.small, color: color.mute, textAlign: 'center' },

  inviteSection: { gap: space.sm },
  inviteSectionTitle: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  inviteCard: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: color.haze,
    ...shadow.card,
  },
  inviteCover: { width: '100%', height: 90 },
  inviteCoverPlaceholder: {
    backgroundColor: color.deep,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inviteBody: { padding: space.md, gap: space.sm },
  inviteInviterRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  inviterAvatar: { width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2 },
  inviterAvatarPlaceholder: { width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2, backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center' },
  inviterLabel: { ...t.small, color: color.mute, flex: 1 },
  inviterName: { fontWeight: '600', color: color.ink },
  inviteTitle: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  inviteMeta: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  inviteMetaText: { ...t.small, color: color.mute },
  inviteActions: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  inviteGoneBanner: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.xs, paddingVertical: space.sm, paddingHorizontal: space.sm, backgroundColor: color.haze, borderRadius: radius.sm },
  inviteGoneText: { ...(t.small as object), color: color.mute, flex: 1 },
  inviteBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: space.sm,
    borderRadius: radius.md,
  },
  inviteBtnDecline: {
    backgroundColor: color.haze,
  },
  inviteBtnDeclineText: { ...t.small, color: color.mute, fontWeight: '600' },
  inviteBtnAccept: {
    backgroundColor: color.ink,
  },
  inviteBtnAcceptText: { ...t.small, color: color.onInk, fontWeight: '700' },
  layoverBanner: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#E3F2FD', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, borderWidth: 1, borderColor: '#BBDEFB' },
  layoverBannerIcon: { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#BBDEFB' },
  layoverBannerBody: { flex: 1, gap: 1 },
  layoverBannerTitle: { fontSize: 14, fontWeight: '700', color: '#0D47A1' },
  layoverBannerSub: { fontSize: 12, fontWeight: '400', color: '#1565C0', opacity: 0.85 },

  segControl: {
    flexDirection: 'row',
    marginHorizontal: space.lg,
    marginTop: space.md,
    marginBottom: space.xs,
    backgroundColor: color.paperRaised,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    padding: 4,
  },
  segBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: radius.pill,
  },
  segBtnActive: { backgroundColor: color.ink },
  segLabel: { ...t.small, fontWeight: '700', color: color.mute, fontSize: 13 },
  segLabelActive: { color: color.onInk },
});

export default function Trips() {
  const scope = usePrivateSurfaceKey();
  return (
    <ScreenErrorBoundary>
      <TripsScreen key={scope} />
    </ScreenErrorBoundary>
  );
}
