import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'; import { showAlert } from '../src/lib/showAlert.ts';
import { View, Text, Image, Pressable, StyleSheet, ActivityIndicator, RefreshControl, TextInput } from 'react-native'; import { FormScrollView } from '../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { MessageCircle, CalendarClock, ChevronDown, ChevronUp, Compass, Shield, UserPlus } from 'lucide-react-native';
import { localDateKey } from '../src/utils/localDate';
import { AppHeader } from '../src/components/ui/AppHeader';
import { getMyFollowing, getMyFollowers, type FollowUser } from '../src/services/follows';
import { useNotificationScope, type NotificationScope } from '../src/hooks/useNotificationScope.ts';
import { useTripGuestList } from '../src/features/trips/shared/useTripGuestList.ts';
import { openCircleChat } from '../src/services/messaging';
import {
  getMyCircleAgeSettings, updateCircleAgeSettings,
  type CircleAgeSettings,
} from '../src/services/circleAgeSettings';
import { getCircleAvailability, type MemberAvailability } from '../src/services/availability';
import { AvailabilityGrid } from '../src/components/AvailabilityGrid';
import { BestDaysBanner } from '../src/components/BestDaysBanner';
import { MeetupCreationSheet } from '../src/components/MeetupCreationSheet';
import { useSession } from '../src/context/SessionContext';
import { color, space, radius, type as t, shadow, icon, avatar, dot } from '../src/theme/tokens';
import { HighlightRing } from '../src/components/HighlightRing';
import { HighlightViewer } from '../src/components/HighlightViewer';
import { useHighlightRingState } from '../src/hooks/useHighlightRingState';
import { UserAvatarButton } from '../src/components/interaction/UserAvatarButton';
import { UserNameButton } from '../src/components/interaction/UserNameButton';
import { UserOverflowMenu } from '../src/components/interaction/UserOverflowMenu'; import { MenuFocusList, MenuFocusHost } from '../src/components/interaction/MenuFocusScope.tsx';
import { useBlockedIds } from '../src/context/BlockedIdsContext';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { usePlainBottomInset } from '../src/hooks/useBottomInset'; import { MyCircleMembersPanel } from '../src/components/circle/MyCircleMembersPanel'; import { JoinedCirclesPanel } from '../src/components/circle/JoinedCirclesPanel'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { formatStoredDay, lowerLimit, numberProblem, parseTypedInteger, tr, withoutMarks } from '../src/i18n/index.ts'; import { trx } from '../src/i18n/rich.ts';


function CircleUserRow({
  u, reason, tripId, guests,
}: { u: FollowUser; reason?: string; tripId?: string; guests: ReturnType<typeof useTripGuestList> }) {
  const ringState = useHighlightRingState(u.id);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const { blockedIds, blockerIds } = useBlockedIds();
  const blocked = hidden || blockedIds.has(u.id) || blockerIds.has(u.id);
  const listed = useRef(false);
  React.useLayoutEffect(() => {
    listed.current = !blocked;
    return () => { listed.current = false; };
  }, [blocked, u.id, tripId]);
  if (blocked) return null;

  const displayName = u.name ?? u.handle ?? tr('circle.traveler');
  const status = guests.sent.includes(u.id) ? tr('circle.invited2')
    : guests.invited.some(m => m.id === u.id) ? tr('circle.pending')
    : guests.members.some(m => m.id === u.id) ? tr('circle.onTrip') : null;
  function handleInvite() {
    void guests.invite({ ...u, name: u.name ?? '', handle: u.handle ?? '' }, () => listed.current);
  }

  return (
    <>
      <View style={styles.row}>
        <HighlightRing
          hasActive={ringState?.hasActive ?? false}
          allViewed={ringState?.allViewed ?? false}
          size={52}
          ringWidth={2}
          gap={2}
          onPress={ringState?.hasActive ? () => setViewerOpen(true) : undefined}
        >
          <UserAvatarButton userId={u.id} handle={u.handle} avatarUrl={u.avatarUrl} size={52} />
        </HighlightRing>
        <View style={{ flex: 1 }}>
          <UserNameButton userId={u.id} handle={u.handle} displayName={displayName} style={styles.name} />
          {u.handle ? <Text style={styles.handle}>@{u.handle}</Text> : null}
          {reason ? <Text style={styles.reason}>{reason}</Text> : null}
        </View>
        {tripId ? (
          status ? <Text style={styles.reason}>{status}</Text> : guests.canSelect(u.id) ? (
            <Pressable
              style={[styles.inviteBtn, !!guests.sending && styles.inviteBtnDone]}
              onPress={handleInvite}
              accessibilityRole="button"
              accessibilityLabel={tr('circle.invite', { displayName })}
              disabled={!!guests.sending}
              hitSlop={8}
            >
              {guests.sending === u.id ? (
                <ActivityIndicator size="small" color={color.onInk} />
              ) : (
                <>
                  <UserPlus size={13} color={color.onInk} />
                  <Text style={styles.inviteBtnText}>{tr('common.invite')}</Text>
                </>
              )}
            </Pressable>
          ) : null
        ) : (
          <UserOverflowMenu
            userId={u.id}
            displayName={displayName}
            onBlockSuccess={() => setHidden(true)}
          />
        )}
      </View>
      <HighlightViewer
        visible={viewerOpen}
        highlights={ringState?.highlights ?? []}
        onClose={() => setViewerOpen(false)}
      />
    </>
  );
}

function next14Days(): string[] {
  const days: string[] = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let i = 0; i < 14; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    // LOCAL day, not toISOString()'s UTC day — east of UTC the first column was
    // yesterday and the 14th bookable day silently vanished.
    days.push(localDateKey(d));
  }
  return days;
}

// RichText surface note: the Circle screen displays the viewer's own travel circle
// (a per-user singleton — no parameterised /circle/:id route exists).  Circle data
// is a flat member list; there is no freeform description field on the circle model.
// If a circle bio/description is added in the future, render it with:
//   <RichText content={circle.description} tags={circle.descriptionTags} hashtagUsages={circle.descriptionHashtags} />
export default function Circle() {
  'use no memo'; const { userId, isAuthed, configured, sessionRevision } = useSession();
  const { tripId } = useLocalSearchParams<{ tripId?: string }>();
  const scope = useNotificationScope(JSON.stringify([userId, tripId, isAuthed, configured]));
  if (!scope.isCurrent() || scope.owner?.ownerId !== userId || !configured || !isAuthed) {
    return <AppHeader variant="detail" title={tr('circle.circle')} onBack={router.back} />;
  }
  return <CircleSession key={JSON.stringify([userId, sessionRevision, tripId])} scope={scope} tripId={tripId} />;
}

type CircleProps = { scope: NotificationScope; tripId?: string };
type CircleTab = 'circle' | 'followers';

// Preserve only the selected tab and the focus handoff across a privacy reload.
// Member data and pending reads still retire with the old notification scope.
function CircleSession(props: CircleProps) {
  const [tab, setTab] = useState<CircleTab>('circle');
  return (
    <MenuFocusHost>
      <CircleContent key={props.scope.key} {...props} tab={tab} setTab={setTab} />
    </MenuFocusHost>
  );
}

function CircleContent({ scope, tripId, tab, setTab }: CircleProps & { tab: CircleTab; setTab: (tab: CircleTab) => void }) {
  const navBarScrollHandler = useNavBarScrollHandler();
  const bottomInset = usePlainBottomInset();
  const { userId, isAuthed, configured } = useSession();
  const guests = useTripGuestList(tripId, scope);
  const sequence = useRef(0); const selectedTab = useRef<View>(null);
  const [following, setFollowing]   = useState<FollowUser[]>([]);
  const [followers, setFollowers]   = useState<FollowUser[]>([]);
  const [listFailed, setListFailed] = useState({ circle: false, followers: false }); // a failed read, not an empty list
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [openingChatOf, setOpeningChatOf] = useState<string | null>(null); // a circle is named by its owner's id
  const chatLoading = openingChatOf !== null;
  const [avMembers,   setAvMembers]   = useState<MemberAvailability[]>([]);
  const [avExpanded,  setAvExpanded]  = useState(false);
  const [meetupDate,  setMeetupDate]  = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  // Circle age settings
  const [ageSettings, setAgeSettings] = useState<CircleAgeSettings | null>(null);
  const [ageSettingsOpen, setAgeSettingsOpen] = useState(false);
  const [ageEnabled, setAgeEnabled] = useState(false);
  const [minAgeStr, setMinAgeStr] = useState('');
  const [maxAgeStr, setMaxAgeStr] = useState('');
  const [ageSaving, setAgeSaving] = useState(false);
  const [ageRead, setAgeRead] = useState<'reading' | 'read' | 'failed'>('reading'); // an unread limit must not be saved as none

  const live = configured && isAuthed;
  const circleDays = useMemo(() => next14Days(), []);

  const load = useCallback(async (isRefresh = false) => {
    if (!scope.isCurrent()) return;
    const ticket = ++sequence.current;
    const context = { isCurrent: () => scope.isCurrent() && ticket === sequence.current };
    if (isRefresh) { setRefreshing(true); void guests.reload(); } else setLoading(true);
    const [fwRes, frRes] = await Promise.all([getMyFollowing(context), getMyFollowers(context)]);
    if (!context.isCurrent()) return;
    setFollowing(fwRes.data ?? []);
    setFollowers(frRes.data ?? []);
    setListFailed({ circle: !fwRes.ok, followers: !frRes.ok });
    setRefreshing(false);
    setLoading(false);
  }, [scope, guests.reload]);

  useEffect(() => {
    if (live && userId) {
      getCircleAvailability(userId).then((res) => {
        if (res.ok && res.data) setAvMembers(res.data.members);
      });
    }
  }, [live, userId]);

  useEffect(() => { load(); }, [load]);

  const readAgeSettings = useCallback(async () => {
    setAgeRead('reading');
    const res = await getMyCircleAgeSettings();
    if (!scope.isCurrent()) return;
    if (res.ok && res.data) {
      setAgeSettings(res.data);
      setAgeEnabled(res.data.ageLimitEnabled);
      setMinAgeStr(res.data.minAge != null ? String(res.data.minAge) : '');
      setMaxAgeStr(res.data.maxAge != null ? String(res.data.maxAge) : '');
    }
    setAgeRead(res.ok ? 'read' : 'failed');
  }, [scope]);
  useEffect(() => { if (live) void readAgeSettings(); }, [live, readAgeSettings]);

  async function handleSaveAgeSettings() {
    if (!scope.isCurrent() || ageSaving) return; const unread = ageEnabled && numberProblem([tr('circle.minAge'), lowerLimit(minAgeStr)], [tr('circle.maxAge'), maxAgeStr]); if (unread) { showAlert(tr('common.notSaved'), unread); return; }
    setAgeSaving(true);
    const minAge = ageEnabled ? parseTypedInteger(lowerLimit(minAgeStr)) : null;
    const maxAge = ageEnabled ? parseTypedInteger(maxAgeStr) : null;
    const res = await updateCircleAgeSettings({
      ageLimitEnabled: ageEnabled,
      minAge,
      maxAge,
    });
    if (!scope.isCurrent()) return;
    setAgeSaving(false);
    if (res.ok && res.data) {
      setAgeSettings(res.data);
      showAlert(tr('circle.saved'), tr('circle.yourCircleAgeSettingsHaveBeenUpdated'));
    } else {
      showAlert(tr('common.error'), errorCopy(res.message, tr('circle.couldNotSaveAgeSettings')));
    }
  }

  function circleReason(u: FollowUser, activeTab: 'circle' | 'followers'): string | undefined {
    if (activeTab === 'circle') {
      return u.followsYou ? tr('circle.followsYouBack') : undefined;
    }
    return u.youFollow ? tr('circle.mutual') : tr('circle.followsYou');
  }

  const list = tab === 'circle' ? following : followers;

  async function openChatOf(circleOwnerId: string, fallbackTitle: string) {
    if (!scope.isCurrent() || chatLoading) return;
    setOpeningChatOf(circleOwnerId);
    const res = await openCircleChat(circleOwnerId);
    if (!scope.isCurrent()) return;
    setOpeningChatOf(null);
    if (res.ok && res.data) {
      const { threadId, title } = res.data;
      const params = new URLSearchParams({ title: title ?? withoutMarks(fallbackTitle), threadType: 'circle', contextId: circleOwnerId });
      router.push(`/messages/${threadId}?${params.toString()}`);
    } else {
      showAlert(tr('circle.chatUnavailable'), errorCopy(res.message, circleOwnerId === userId ? tr('circle.couldNotOpenCircleChat') : tr('circle.couldNotOpenCircleChat2')));
    }
  }
  const handleOpenCircleChat = () => { if (userId) void openChatOf(userId, tr('circle.myCircle')); };

  const freeCount = avMembers.filter((m) => m.quickStatus?.status === 'free_now').length;

  // Compute best days client-side from weekly availability + upcoming 14 days
  const WDAY_IDX = ['sun','mon','tue','wed','thu','fri','sat'];
  const bestDays = useMemo(() => {
    return circleDays
      .map((date) => {
        const wd = WDAY_IDX[new Date(date + 'T12:00:00').getDay()];
        const count = avMembers.filter((m) => {
          if (Object.keys(m.weeklyDays).length === 0) return false;
          return ((m.weeklyDays as any)[wd]?.length ?? 0) > 0;
        }).length;
        return { date, count };
      })
      .filter((d) => d.count >= 2)
      .sort((a, b) => b.count - a.count)
      .slice(0, 3);
  }, [avMembers, circleDays]);

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingBottom: bottomInset }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={color.signal} />}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
      >
        <AppHeader
          variant="detail"
          title={tr('circle.circle')}
          onBack={router.back}
          rightActions={[
            { icon: <Compass size={22} color={color.signal} />, onPress: () => router.push('/discover' as any), accessibilityLabel: tr('circle.discoverTravelers') },
          ]}
        />

        {tripId ? (
          <View style={styles.tripInviteBanner}>
            <UserPlus size={14} color={color.signal} />
            <Text style={styles.tripInviteBannerText}>
              {guests.loading ? tr('circle.checkingGuestList') : guests.failed ? tr('circle.couldNotLoadGuestList')
                : guests.uncertain ? tr('circle.invitationNotConfirmed')
                : guests.canInvite ? (guests.trip?.title ? tr('circle.selectSomeoneInvite', { title: guests.trip.title }) : tr('circle.selectSomeoneInviteYourTrip'))
                : tr('circle.invitationsUnavailableTrip')}
            </Text>
            {!guests.loading && (guests.uncertain || guests.failed) && (
              <Pressable onPress={guests.reload} accessibilityRole="button" hitSlop={8}>
                <Text style={styles.retry}>{guests.failed ? tr('common.tryAgain') : tr('circle.checkGuestList')}</Text>
              </Pressable>
            )}
          </View>
        ) : null}

        {userId ? (
          <Pressable
            style={styles.chatBtn}
            onPress={handleOpenCircleChat}
            disabled={chatLoading}
          >
            <View style={{ position: 'relative' }}>
              <MessageCircle size={15} color={color.onInk} />
              <View style={styles.unreadDot} />
            </View>
            <Text style={styles.chatBtnText}>{tr('circle.circleChat')}</Text>
          </Pressable>
        ) : null}

        <View style={styles.tabBar}>
          <Pressable ref={tab === 'circle' ? selectedTab : undefined} testID="circle-tab-circle" style={[styles.tab, tab === 'circle' && styles.tabActive]} onPress={() => setTab('circle')}>
            <Text style={[styles.tabText, tab === 'circle' && styles.tabTextActive]}>
              {following.length > 0 ? tr('circle.followingCount', { count: following.length }) : tr('circle.following')}
            </Text>
          </Pressable>
          <Pressable ref={tab === 'followers' ? selectedTab : undefined} testID="circle-tab-followers" style={[styles.tab, tab === 'followers' && styles.tabActive]} onPress={() => setTab('followers')}>
            <Text style={[styles.tabText, tab === 'followers' && styles.tabTextActive]}>
              {followers.length > 0 ? tr('circle.followersCount', { count: followers.length }) : tr('circle.followers')}
            </Text>
          </Pressable>
        </View>

        {tab === 'circle' && userId && (
          <Pressable
            style={[styles.chatBanner, chatLoading && { opacity: 0.6 }]}
            onPress={handleOpenCircleChat}
            disabled={chatLoading}
          >
            {chatLoading && openingChatOf === userId
              ? <ActivityIndicator size="small" color={color.onInk} />
              : <MessageCircle size={16} color={color.onInk} />
            }
            <Text style={styles.chatBannerText}>{tr('circle.circleGroupChat')}</Text>
            <Text style={styles.chatBannerSub}>{tr('circle.messageEveryoneCircle')}</Text>
          </Pressable>
        )}

        {/* TM-social PLAT-F11 — trusted-circle membership: who holds circle access, invite, remove */}
        {tab === 'circle' && live && userId && !tripId && <MyCircleMembersPanel ownerId={userId} />}
        {tab === 'circle' && live && userId && !tripId && (
          <JoinedCirclesPanel viewerId={userId} opening={openingChatOf} onOpenChat={(ownerId, title) => { void openChatOf(ownerId, title); }} />
        )}

        {/* Circle age settings — only shown in circle tab for the logged-in owner */}
        {tab === 'circle' && live && (
          <View style={styles.ageSection}>
            <Pressable style={styles.ageHead} onPress={() => setAgeSettingsOpen((v) => !v)}>
              <Text style={styles.ageTitle}>{tr('circle.circleAgeLimit')}</Text>
              {ageSettings?.ageLimitEnabled && ageSettings.label && (
                <View style={styles.ageBadge}>
                  <Text style={styles.ageBadgeText}>{ageSettings.label}</Text>
                </View>
              )}
              <View style={{ flex: 1 }} />
              {ageSettingsOpen
                ? <ChevronUp size={16} color={color.mute} />
                : <ChevronDown size={16} color={color.mute} />}
            </Pressable>
            {ageSettingsOpen && ageRead !== 'read' && (
              <View style={styles.ageBody}>
                {ageRead === 'reading' ? <ActivityIndicator size="small" color={color.signal} accessibilityLabel={tr('circle.loadingYourAgeLimit')} /> : (
                  <>
                    <Text style={styles.ageHint} accessibilityRole="alert">{tr('circle.yourAgeLimitCouldNotLoadedNothing')}</Text>
                    <Pressable style={styles.ageSaveBtn} onPress={() => { void readAgeSettings(); }} accessibilityRole="button">
                      <Text style={styles.ageSaveBtnText}>{tr('common.tryAgain')}</Text>
                    </Pressable>
                  </>
                )}
              </View>
            )}
            {ageSettingsOpen && ageRead === 'read' && (
              <View style={styles.ageBody}>
                <View style={styles.ageToggleRow}>
                  <Text style={styles.ageToggleLabel}>{tr('circle.enableAgeRestriction')}</Text>
                  <Pressable accessibilityRole="switch" accessibilityLabel={tr('circle.enableAgeRestriction')} accessibilityState={{ checked: ageEnabled }}
                    style={[styles.toggle, ageEnabled && styles.toggleOn]}
                    onPress={() => setAgeEnabled((v) => !v)}
                    hitSlop={8}
                  >
                    <View style={[styles.toggleThumb, ageEnabled && styles.toggleThumbOn]} />
                  </Pressable>
                </View>
                {ageEnabled && (
                  <View style={styles.ageRangeRow}>
                    <View style={styles.ageRangeField}>
                      <Text style={styles.ageHint}>{tr('circle.minAge')}</Text>
                      <TextInput
                        style={styles.ageInput}
                        value={minAgeStr}
                        onChangeText={setMinAgeStr}
                        placeholder={tr('circle.forExample', { example: 18 })}
                        placeholderTextColor={color.faint}
                        keyboardType="number-pad"
                        maxLength={3}
                      />
                    </View>
                    <Text style={styles.ageDash}>–</Text>
                    <View style={styles.ageRangeField}>
                      <Text style={styles.ageHint}>{tr('circle.maxAge')}</Text>
                      <TextInput
                        style={styles.ageInput}
                        value={maxAgeStr}
                        onChangeText={setMaxAgeStr}
                        placeholder={tr('circle.forExample', { example: 35 })}
                        placeholderTextColor={color.faint}
                        keyboardType="number-pad"
                        maxLength={3}
                      />
                    </View>
                  </View>
                )}
                {ageEnabled && (
                  <Text style={styles.ageHint}>
                    {tr('circle.peopleOutsideRangeWillBlockedFromAccepting')}
                  </Text>
                )}
                <Pressable
                  style={[styles.ageSaveBtn, ageSaving && { opacity: 0.6 }]}
                  onPress={handleSaveAgeSettings}
                  disabled={ageSaving}
                >
                  {ageSaving
                    ? <ActivityIndicator size="small" color={color.onInk} />
                    : <Text style={styles.ageSaveBtnText}>{tr('common.save')}</Text>}
                </Pressable>
              </View>
            )}
          </View>
        )}

        {tab === 'circle' && following.length > 0 && (
          <View style={styles.safeReturnHint}>
            <Shield size={13} color={color.deep} />
            <Text style={styles.safeReturnHintText}>
              {trx('circle.peopleFollowCanAddedSafeReturnPersonal', { text: <Text style={styles.safeReturnHintBold}>{tr('circle.trustedContacts')}</Text> })

}
            </Text>
          </View>
        )}

        {loading ? (
          <MenuFocusList order={[]} fallback={selectedTab}>
            <View style={{ paddingVertical: 40, alignItems: 'center' }}>
              <ActivityIndicator color={color.signal} />
            </View>
          </MenuFocusList>
        ) : (
          <View style={{ padding: space.lg, gap: space.md }}>
            {/* ── Availability grid — shown when circle data is loaded ── */}
            {live && avMembers.length > 0 && (
              <View style={styles.avSection}>
                <Pressable style={styles.avHead} onPress={() => setAvExpanded((v) => !v)}>
                  <CalendarClock size={14} color={color.deep} />
                  <Text style={styles.avTitle}>{tr('circle.circleAvailability')}</Text>
                  {freeCount > 0 && (
                    <View style={styles.avBadge}>
                      <Text style={styles.avBadgeText}>{tr('circle.freeNow', { count: freeCount })}</Text>
                    </View>
                  )}
                  <View style={{ flex: 1 }} />
                  {avExpanded
                    ? <ChevronUp size={16} color={color.mute} />
                    : <ChevronDown size={16} color={color.mute} />}
                </Pressable>

                {avExpanded && (
                  <View style={styles.avCard}>
                    {bestDays.length > 0 && (
                      <BestDaysBanner
                        bestDays={bestDays}
                        totalMembers={avMembers.length}
                        onDayPress={(date) => setSelectedDay(date)}
                      />
                    )}
                    <AvailabilityGrid
                      members={avMembers}
                      days={circleDays}
                      currentUserId={userId ?? ''}
                      mode="circle"
                      onEditOwn={() => router.push('/availability')}
                      onPlanMeetup={(date) => setMeetupDate(date)}
                      selectedDay={selectedDay}
                      onSelectedDayChange={setSelectedDay}
                    />
                    <Pressable style={styles.avEditBtn} onPress={() => router.push('/availability')}>
                      <Text style={styles.avEditBtnText}>{tr('circle.updateMyAvailability')}</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            )}

            {/* ── Following / Followers list ── */}
            <MenuFocusList order={list.map(u => u.id)} fallback={selectedTab}>{list.map((u) => (
              <CircleUserRow key={u.id} u={u} reason={circleReason(u, tab)} tripId={tripId} guests={guests} />
            ))}</MenuFocusList>
            {list.length === 0 && listFailed[tab] && (
              <View style={styles.emptyBox} testID="circle-list-error">
                <Text style={styles.emptyTitle}>
                  {tab === 'circle' ? tr('circle.yourCircleCouldNotLoaded') : tr('circle.yourFollowersCouldNotLoaded')}
                </Text>
                <Pressable onPress={() => void load(true)} accessibilityRole="button" accessibilityLabel={tab === 'circle' ? tr('circle.tryLoadingCircleAgain') : tr('circle.tryLoadingFollowersAgain')}>
                  <Text style={styles.retry}>{tr('common.tryAgain')}</Text>
                </Pressable>
              </View>
            )}
            {list.length === 0 && !listFailed[tab] && (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyIcon}>{tab === 'circle' ? '🌍' : '👥'}</Text>
                <Text style={styles.emptyTitle}>
                  {tab === 'circle' ? tr('circle.noOneCircleYet') : tr('circle.noFollowersYet')}
                </Text>
                <Text style={styles.emptyNote}>
                  {tab === 'circle'
                    ? tr('circle.findTravelersFollowThemBuildCircle')
                    : tr('circle.sharePassportConnectOtherTravelers')}
                </Text>
              </View>
            )}
          </View>
        )}
      </FormScrollView>

      {/* Meetup creation — triggered from availability grid "Plan meetup this day" */}
      {meetupDate && userId && (
        <MeetupCreationSheet
          circleOwnerId={userId}
          initialTitle={withoutMarks(tr('circle.meetup', { meetupDate: formatStoredDay(meetupDate) }))}
          onDismiss={() => setMeetupDate(null)}
          onCreated={(_, closed) => { if (!closed) setMeetupDate(null); }} // closed: another sheet may be open now
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  chatBtn: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginHorizontal: space.lg, marginTop: space.md, paddingVertical: space.sm + 2, paddingHorizontal: space.lg, borderRadius: radius.pill, backgroundColor: color.signal },
  chatBtnText: { ...t.bodyStrong, color: color.onInk, fontSize: 14, flexShrink: 1 },
  unreadDot: { position: 'absolute', top: -3, end: -3, width: dot.s7, height: dot.s7, borderRadius: dot.s7 / 2, backgroundColor: color.onInk },
  tabBar: { flexDirection: 'row', gap: space.sm, margin: space.lg, marginBottom: 0, padding: 4, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.pill },
  tab: { flex: 1, paddingHorizontal: space.xs, paddingVertical: space.sm, borderRadius: radius.pill, alignItems: 'center' },
  tabActive: { backgroundColor: color.ink },
  tabText: { ...t.bodyStrong, textAlign: 'center', color: color.mute, fontSize: 13 },
  tabTextActive: { color: color.onInk },

  chatBanner: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    marginHorizontal: space.lg, marginTop: space.md, marginBottom: 0,
    backgroundColor: color.signal, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.md,
  },
  chatBannerText: { ...t.bodyStrong, color: color.onInk, flex: 1 },
  chatBannerSub: { ...t.small, color: color.onInk + 'BB', fontSize: 11, flexShrink: 1, maxWidth: '55%' },

  avSection: { borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised, overflow: 'hidden' },
  avHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md },
  avTitle: { ...t.bodyStrong, color: color.ink, fontSize: 14, flexShrink: 1 },
  avBadge: { backgroundColor: '#FEF9C3', paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.pill },
  avBadgeText: { fontSize: 11, fontWeight: '700', color: '#A16207' },
  avCard: { borderTopWidth: 1, borderTopColor: color.haze, paddingHorizontal: space.md, paddingBottom: space.md, gap: space.sm },
  avEditBtn: { alignSelf: 'flex-start' },
  avEditBtnText: { ...t.small, color: color.signal, fontWeight: '700' },
  safeReturnHint: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    marginHorizontal: space.lg, marginTop: space.sm, marginBottom: 0,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    paddingHorizontal: space.md, paddingVertical: space.sm + 2,
  },
  safeReturnHintText: { ...t.small, color: color.mute, fontSize: 12, lineHeight: 18, flex: 1 },
  safeReturnHintBold: { fontWeight: '700', color: color.ink },

  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md },
  avatar: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, backgroundColor: color.haze },
  avatarEmpty: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#F0EDE8' },
  name: { ...t.bodyStrong, color: color.ink },
  handle: { ...t.small, color: color.mute, marginTop: 2, fontFamily: 'Courier' },
  reason: { fontSize: 11, color: color.signal, marginTop: 2 },
  emptyBox: { alignItems: 'center', gap: space.sm, paddingVertical: space.xxl },
  emptyIcon: { fontSize: 48 },
  emptyTitle: { ...t.bodyStrong, color: color.ink, textAlign: 'center' },
  emptyNote: { ...t.small, color: color.mute, textAlign: 'center', lineHeight: 18 },
  retry: { ...t.bodyStrong, color: color.signal, marginTop: space.sm, textAlign: 'center' },
  discoverBtn: { padding: 4 },

  ageSection: { marginHorizontal: space.lg, marginTop: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised, overflow: 'hidden', ...shadow.card },
  ageHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md },
  ageTitle: { ...t.bodyStrong, color: color.ink, fontSize: 14, flexShrink: 1 },
  ageBadge: { backgroundColor: '#FEF3C7', paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.pill, borderWidth: 1, borderColor: '#F59E0B' },
  ageBadgeText: { fontSize: 11, fontWeight: '700', color: '#92400E' },
  ageBody: { borderTopWidth: 1, borderTopColor: color.haze, padding: space.md, gap: space.sm },
  ageToggleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  ageToggleLabel: { ...t.body, color: color.ink, fontWeight: '600', fontSize: 13 },
  ageHint: { ...t.small, color: color.mute, fontSize: 11 },
  ageRangeRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
  ageRangeField: { flex: 1, gap: 4 },
  ageInput: { ...t.body, color: color.ink, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 8, backgroundColor: color.paper, textAlign: 'center' },
  ageDash: { ...t.bodyStrong, color: color.mute, marginBottom: 8 },
  ageSaveBtn: { backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: space.sm + 2, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  ageSaveBtnText: { ...t.bodyStrong, color: color.onInk, fontSize: 13 },
  toggle: { width: 44, height: 26, borderRadius: 13, backgroundColor: color.haze, justifyContent: 'center', paddingHorizontal: 2 },
  toggleOn: { backgroundColor: color.signal },
  toggleThumb: { width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2, backgroundColor: color.paperRaised },
  toggleThumbOn: { alignSelf: 'flex-end' },
  tripInviteBanner: { flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: 16, marginTop: 8, marginBottom: 2, backgroundColor: '#EFF6FF', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: '#BFDBFE' },
  tripInviteBannerText: { fontSize: 13, fontWeight: '600', color: '#1D4ED8', flexShrink: 1 },
  inviteBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: color.signal, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 6 },
  inviteBtnDone: { backgroundColor: color.mute },
  inviteBtnText: { fontSize: 12, fontWeight: '700', color: color.onInk },
});
