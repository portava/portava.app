import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'; import { showAlert } from '../src/lib/showAlert.ts';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, RefreshControl } from 'react-native'; import { FormScrollView } from '../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { useReadAfterLeaving } from '../src/hooks/useRefreshOnReturn.ts';
import { ArrowRight, MessageCircle, Check, ChevronDown, ChevronRight, ChevronUp, Compass, Shield, UserPlus, Users } from 'lucide-react-native';
import { localDateKey } from '../src/utils/localDate';
import { AppHeader } from '../src/components/ui/AppHeader'; import { PageClock } from '../src/components/ui/DarkPage.tsx';
import { getMyFollowing, getMyFollowers, type FollowUser } from '../src/services/follows';
import { useNotificationScope, type NotificationScope } from '../src/hooks/useNotificationScope.ts'; import { useUnderShareSheet } from '../src/hooks/useUnderShareSheet.ts';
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
import { avatar, color, radius } from '../src/theme/tokens'; import { brand, corner, voice } from '../src/theme/brand.ts'; import { EmptyState } from '../src/components/ui/EmptyState.tsx';
import { choice, FieldInput, field, SwitchMark } from '../src/components/ui/formKit.tsx'; import { circle, EDGE } from '../src/components/circle/circleLook.ts';
import { HighlightRing } from '../src/components/HighlightRing';
import { HighlightViewer } from '../src/components/HighlightViewer';
import { useHighlightRingState } from '../src/hooks/useHighlightRingState';
import { UserAvatarButton } from '../src/components/interaction/UserAvatarButton';
import { UserNameButton } from '../src/components/interaction/UserNameButton';
import { UserOverflowMenu } from '../src/components/interaction/UserOverflowMenu'; import { MenuFocusList, MenuFocusHost } from '../src/components/interaction/MenuFocusScope.tsx';
import { useBlockedIds } from '../src/context/BlockedIdsContext';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { usePlainBottomInset } from '../src/hooks/useBottomInset'; import { MyCircleMembersPanel } from '../src/components/circle/MyCircleMembersPanel'; import { JoinedCirclesPanel } from '../src/components/circle/JoinedCirclesPanel'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { primaryIdentityText, handleUnderName } from '../src/lib/displayIdentity.ts'; import { webState } from '../src/lib/spokenOnWeb';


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

  const displayName = primaryIdentityText(u), beside = handleUnderName(u);
  const status = guests.sent.includes(u.id) ? 'Invited'
    : guests.invited.some(m => m.id === u.id) ? 'Pending'
    : guests.members.some(m => m.id === u.id) ? 'On trip' : null;
  function handleInvite() {
    void guests.invite({ ...u, name: u.name ?? '', handle: u.handle ?? '' }, () => listed.current);
  }

  return (
    <>
      <View style={circle.person}>
        <View style={styles.faceRoom}><HighlightRing
          hasActive={ringState?.hasActive ?? false}
          allViewed={ringState?.allViewed ?? false}
          size={56}
          ringWidth={2}
          gap={2}
          onPress={ringState?.hasActive ? () => setViewerOpen(true) : undefined} accessibilityLabel={`Open highlights for ${displayName}`}
        >
          <UserAvatarButton userId={u.id} handle={u.handle} avatarUrl={u.avatarUrl} size={56} inRing={ringState?.hasActive} />
        </HighlightRing></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <UserNameButton userId={u.id} handle={u.handle} displayName={displayName} style={circle.name} />
          {beside ? <Text style={circle.handle}>{beside}</Text> : null}
          {reason ? <Text style={[circle.handle, circle.strong]}>{reason}</Text> : null}
        </View>
        {tripId ? (
          status ? <View style={styles.told}>{status === 'Pending' ? null : <Check size={18} strokeWidth={2.6} color={brand.ink} />}<Text style={circle.quietActText}>{status}</Text></View> : guests.canSelect(u.id) ? (
            <Pressable
              style={({ pressed }) => [circle.act, !!guests.sending && guests.sending !== u.id && circle.off, pressed && circle.pressed]}
              onPress={handleInvite}
              accessibilityRole="button"
              accessibilityLabel={`Invite ${displayName}`} accessibilityState={{ busy: guests.sending === u.id }}
              disabled={!!guests.sending}
            >
              {guests.sending === u.id ? (
                <ActivityIndicator size="small" color={brand.paper} />
              ) : (
                <>
                  <UserPlus size={18} strokeWidth={2.3} color={brand.paper} />
                  <Text style={circle.actText}>Invite</Text>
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
  const shown = useUnderShareSheet(scope.isCurrent() && scope.owner?.ownerId === userId && configured && isAuthed ? scope : null);
  if (!shown) {
    return <AppHeader variant="detail" title="Circle" onBack={() => returnToPreviousScreen('/')} />;
  }
  return <CircleSession key={JSON.stringify([userId, sessionRevision, tripId])} scope={shown} tripId={tripId} />;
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

  const readAvailability = useCallback(() => {
    if (live && userId) {
      getCircleAvailability(userId).then((res) => {
        if (res.ok && res.data) setAvMembers(res.data.members);
      });
    }
  }, [live, userId]);
  useEffect(readAvailability, [readAvailability]);
  useReadAfterLeaving(readAvailability); // one's own days are changed on another page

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
    if (!scope.isCurrent() || ageSaving) return;
    setAgeSaving(true);
    const minAge = ageEnabled && minAgeStr ? parseInt(minAgeStr) : null;
    const maxAge = ageEnabled && maxAgeStr ? parseInt(maxAgeStr) : null;
    const res = await updateCircleAgeSettings({
      ageLimitEnabled: ageEnabled,
      minAge,
      maxAge,
    });
    if (!scope.isCurrent()) return;
    setAgeSaving(false);
    if (res.ok && res.data) {
      setAgeSettings(res.data);
      showAlert('Saved', 'Your circle age settings have been updated.');
    } else {
      showAlert('There was a problem', errorCopy(res.message, 'Could not save age settings'));
    }
  }

  function circleReason(u: FollowUser, activeTab: 'circle' | 'followers'): string | undefined {
    if (activeTab === 'circle') {
      return u.followsYou ? 'Follows you back' : undefined;
    }
    return u.youFollow ? 'Mutual' : 'Follows you';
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
      const params = new URLSearchParams({ title: title ?? fallbackTitle, threadType: 'circle', contextId: circleOwnerId });
      router.push(`/messages/${threadId}?${params.toString()}`);
    } else {
      showAlert('Chat unavailable', errorCopy(res.message, circleOwnerId === userId ? 'Could not open your circle chat.' : 'Could not open this circle chat.'));
    }
  }
  const handleOpenCircleChat = () => { if (userId) void openChatOf(userId, 'My Circle'); };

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
    <View style={{ flex: 1, backgroundColor: brand.paper }}>
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        contentContainerStyle={[circle.column, { paddingBottom: bottomInset }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={brand.ink} />}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
      >
        <AppHeader
          variant="detail"
          title="Circle"
          onBack={() => returnToPreviousScreen('/')}
          rightActions={[
            { icon: <Compass size={22} strokeWidth={2.2} color={brand.ink} />, onPress: () => router.push('/discover' as any), accessibilityLabel: 'Discover travelers' },
          ]}
        />

        {tripId ? (
          <View style={[circle.strip, styles.tripInviteBanner]}>
            <UserPlus size={20} strokeWidth={2.2} color={brand.ink} />
            <Text style={styles.tripInviteBannerText}>
              {guests.loading ? 'Checking guest list…' : guests.failed ? 'Could not load the guest list.'
                : guests.uncertain ? 'Invitation not confirmed.'
                : guests.canInvite ? `Select someone to invite to ${guests.trip?.title || 'your trip'}`
                : 'Invitations unavailable for this trip.'}
            </Text>
            {!guests.loading && (guests.uncertain || guests.failed) && (
              <Pressable onPress={guests.reload} accessibilityRole="button" style={({ pressed }) => [circle.quietAct, circle.onSoft, pressed && circle.pressed]}>
                <Text style={circle.quietActText}>{guests.failed ? 'Try again' : 'Check guest list'}</Text>
              </Pressable>
            )}
          </View>
        ) : null}

        <View style={styles.tabBar}>
          <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === 'circle' }} {...webState({ selected: tab === 'circle' }, 'tab')} ref={tab === 'circle' ? selectedTab : undefined} testID="circle-tab-circle" style={[styles.tab, tab === 'circle' && styles.tabActive]} onPress={() => setTab('circle')}>
            <Text style={[styles.tabText, tab === 'circle' && styles.tabTextActive]}>
              Following{following.length > 0 ? ` ${following.length}` : ''}
            </Text>
          </Pressable>
          <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === 'followers' }} {...webState({ selected: tab === 'followers' }, 'tab')} ref={tab === 'followers' ? selectedTab : undefined} testID="circle-tab-followers" style={[styles.tab, tab === 'followers' && styles.tabActive]} onPress={() => setTab('followers')}>
            <Text style={[styles.tabText, tab === 'followers' && styles.tabTextActive]}>
              Followers{followers.length > 0 ? ` ${followers.length}` : ''}
            </Text>
          </Pressable>
        </View>

        {tab === 'circle' && userId && (
          <Pressable
            accessibilityRole="button" accessibilityLabel="Circle Group Chat" accessibilityHint="Message everyone in your circle" accessibilityState={{ busy: chatLoading && openingChatOf === userId }}
            style={({ pressed }) => [styles.chatBanner, chatLoading && { opacity: 0.6 }, pressed && circle.pressed]}
            onPress={handleOpenCircleChat}
            disabled={chatLoading}
          >
            <View style={styles.chatBannerMark}>
              {chatLoading && openingChatOf === userId
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <MessageCircle size={22} strokeWidth={2.2} color={brand.ink} />
              }
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.chatBannerText}>Circle Group Chat</Text>
              <Text style={styles.chatBannerSub}>Message everyone in your circle</Text>
            </View>
            <ArrowRight size={22} strokeWidth={2.3} color={brand.paper} />
          </Pressable>
        )}

        {/* TM-social PLAT-F11 — trusted-circle membership: who holds circle access, invite, remove */}
        {tab === 'circle' && live && userId && !tripId && <MyCircleMembersPanel ownerId={userId} />}
        {tab === 'circle' && live && userId && !tripId && (
          <JoinedCirclesPanel viewerId={userId} opening={openingChatOf} onOpenChat={(ownerId, title) => { void openChatOf(ownerId, title); }} />
        )}

        {/* Circle age settings — only shown in circle tab for the logged-in owner */}
        {tab === 'circle' && live && (
          <View style={[styles.fold, styles.ageSection]}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: ageSettingsOpen }} {...webState({ expanded: ageSettingsOpen })} style={({ pressed }) => [styles.foldHead, pressed && circle.pressed]} onPress={() => setAgeSettingsOpen((v) => !v)}>
              <Text style={styles.foldTitle}>Circle Age Limit</Text>
              {ageSettings?.ageLimitEnabled && ageSettings.label && (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{ageSettings.label}</Text>
                </View>
              )}
              {ageSettingsOpen
                ? <ChevronUp size={22} strokeWidth={2.3} color={brand.ink} />
                : <ChevronDown size={22} strokeWidth={2.3} color={brand.ink} />}
            </Pressable>
            {ageSettingsOpen && ageRead !== 'read' && (
              <View style={styles.ageBody}>
                {ageRead === 'reading' ? <ActivityIndicator accessible size="small" color={brand.ink} accessibilityLabel="Loading your age limit" /> : (
                  <>
                    <Text style={circle.small} accessibilityRole="alert">Your age limit could not be loaded. Nothing you saved was changed.</Text>
                    <Pressable style={({ pressed }) => [circle.main, pressed && circle.pressed]} onPress={() => { void readAgeSettings(); }} accessibilityRole="button">
                      <Text style={circle.mainText}>Try again</Text>
                    </Pressable>
                  </>
                )}
              </View>
            )}
            {ageSettingsOpen && ageRead === 'read' && (
              <View style={styles.ageBody}>
                <View style={styles.ageToggleRow}>
                  <Text style={styles.ageToggleLabel}>Enable age restriction</Text>
                  <Pressable accessibilityRole="switch" accessibilityLabel="Enable age restriction" accessibilityState={{ checked: ageEnabled }} {...webState({ checked: ageEnabled }, 'switch')}
                    style={styles.toggle}
                    onPress={() => setAgeEnabled((v) => !v)}
                    hitSlop={{ top: 10, bottom: 8, left: 8, right: 8 }}
                  >
                    <SwitchMark on={ageEnabled} />
                  </Pressable>
                </View>
                {ageEnabled && (
                  <View style={styles.ageRangeRow}>
                    <View style={styles.ageRangeField}>
                      <Text style={field.label}>Min age</Text>
                      <FieldInput
                        style={styles.ageInput}
                        value={minAgeStr}
                        onChangeText={setMinAgeStr}
                        placeholder="e.g. 18" accessibilityLabel="Min age"
                        keyboardType="number-pad"
                        maxLength={3}
                      />
                    </View>
                    <Text style={styles.ageDash}>to</Text>
                    <View style={styles.ageRangeField}>
                      <Text style={field.label}>Max age</Text>
                      <FieldInput
                        style={styles.ageInput}
                        value={maxAgeStr}
                        onChangeText={setMaxAgeStr}
                        placeholder="e.g. 35" accessibilityLabel="Max age"
                        keyboardType="number-pad"
                        maxLength={3}
                      />
                    </View>
                  </View>
                )}
                {ageEnabled && (
                  <Text style={circle.small}>
                    People outside this range will be blocked from accepting circle invites. Leave a field blank for no bound.
                  </Text>
                )}
                <Pressable accessibilityRole="button" accessibilityLabel="Save" accessibilityState={{ busy: ageSaving }}
                  style={({ pressed }) => [circle.main, ageSaving && { opacity: 0.6 }, pressed && circle.pressed]}
                  onPress={handleSaveAgeSettings}
                  disabled={ageSaving}
                >
                  {ageSaving
                    ? <ActivityIndicator size="small" color={brand.paper} />
                    : <Text style={circle.mainText}>Save</Text>}
                </Pressable>
              </View>
            )}
          </View>
        )}

        {tab === 'circle' && following.length > 0 && (
          <View style={styles.safeReturnHint}>
            <Shield size={20} strokeWidth={2.2} color={brand.ink} />
            <Text style={styles.safeReturnHintText}>
              People you follow can be added as{' '}
              <Text style={circle.strong}>Trusted Contacts</Text>
              {' '}in Safe Return, a personal check-in system that alerts your circle if you don't confirm you're safe on time.
            </Text>
          </View>
        )}

        {loading ? (
          <MenuFocusList order={[]} fallback={selectedTab}>
            <View style={{ paddingVertical: 40, alignItems: 'center' }}>
              <ActivityIndicator color={brand.ink} />
            </View>
          </MenuFocusList>
        ) : (
          <View style={styles.list}>
            {/* ── Availability grid — shown when circle data is loaded ── */}
            {live && avMembers.length > 0 && (
              <View style={styles.fold}>
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: avExpanded }} {...webState({ expanded: avExpanded })} style={({ pressed }) => [styles.foldHead, pressed && circle.pressed]} onPress={() => setAvExpanded((v) => !v)}>
                  <Text style={styles.foldTitle}>Circle Availability</Text>
                  {freeCount > 0 && (
                    <View style={styles.badge}>
                      <Text style={[styles.badgeText, { color: color.deep }]}>{freeCount} free now</Text>
                    </View>
                  )}
                  {avExpanded
                    ? <ChevronUp size={22} strokeWidth={2.3} color={brand.ink} />
                    : <ChevronDown size={22} strokeWidth={2.3} color={brand.ink} />}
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
                    <Pressable accessibilityRole="button" style={({ pressed }) => [circle.quietAct, circle.onSoft, styles.avEditBtn, pressed && circle.pressed]} onPress={() => router.push('/availability')}>
                      <Text style={circle.quietActText}>Update my availability</Text>
                      <ChevronRight size={18} strokeWidth={2.4} color={brand.ink} />
                    </Pressable>
                  </View>
                )}
              </View>
            )}

            {/* ── Following / Followers list ── */}
            {tab === 'circle' && list.length > 0 ? <Text style={styles.listTitle} accessibilityRole="header">People you follow</Text> : null}
            <MenuFocusList order={list.map(u => u.id)} fallback={selectedTab}>{list.map((u) => (
              <CircleUserRow key={u.id} u={u} reason={circleReason(u, tab)} tripId={tripId} guests={guests} />
            ))}</MenuFocusList>
            {list.length === 0 && listFailed[tab] && (
              <View style={styles.emptyBox} testID="circle-list-error">
                <Text style={circle.section}>
                  {tab === 'circle' ? 'Your circle could not be loaded' : 'Your followers could not be loaded'}
                </Text>
                <Pressable onPress={() => void load(true)} accessibilityRole="button" accessibilityLabel={tab === 'circle' ? 'Try loading your circle again' : 'Try loading your followers again'} style={({ pressed }) => [circle.main, pressed && circle.pressed]}>
                  <Text style={circle.mainText}>Try again</Text>
                </Pressable>
              </View>
            )}
            {list.length === 0 && !listFailed[tab] && (
              <View style={styles.nobody}>
                <EmptyState
                  icon={tab === 'circle' ? Compass : Users}
                  title={tab === 'circle' ? 'No one in your circle yet' : 'No followers yet'}
                  description={tab === 'circle'
                    ? 'Find travelers and follow them to build your circle.'
                    : 'Share your passport and connect with other travelers.'}
                />
              </View>
            )}
          </View>
        )}
      </FormScrollView><PageClock past />

      {/* Meetup creation — triggered from availability grid "Plan meetup this day" */}
      {meetupDate && userId && (
        <MeetupCreationSheet
          circleOwnerId={userId}
          initialTitle="Meetup" initialDate={meetupDate}
          onDismiss={() => setMeetupDate(null)}
          onCreated={(_, closed) => { if (!closed) setMeetupDate(null); }} // closed: another sheet may be open now
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  tabBar: { flexDirection: 'row', gap: 4, marginHorizontal: EDGE, marginTop: 12, padding: 4, backgroundColor: brand.soft, borderRadius: radius.pill },
  tab: { flex: 1, minHeight: 44, paddingHorizontal: 10, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  tabActive: { backgroundColor: brand.ink },
  tabText: { ...choice.text, color: brand.secondary, textAlign: 'center' },
  tabTextActive: { color: brand.paper },

  // The one thing to do here: write to everybody at once
  chatBanner: { flexDirection: 'row', alignItems: 'center', gap: 14, marginHorizontal: EDGE, marginTop: 16, padding: 16, paddingRight: 20, borderRadius: corner.card, backgroundColor: brand.ink },
  chatBannerMark: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  chatBannerText: { ...voice.card, color: brand.paper },
  chatBannerSub: { ...circle.small, color: brand.onInk, marginTop: 1 },

  // What opens in place: one's age limit, the days of the circle
  fold: { borderRadius: 24, backgroundColor: brand.soft, overflow: 'hidden' },
  foldHead: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18, paddingVertical: 10 },
  foldTitle: { ...circle.name, flex: 1 },
  badge: { backgroundColor: brand.paper, paddingHorizontal: 12, paddingVertical: 5, borderRadius: radius.pill },
  badgeText: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  avCard: { paddingHorizontal: 14, paddingBottom: 16, gap: 10 },
  avEditBtn: { alignSelf: 'flex-start', marginTop: 4 },

  ageSection: { marginHorizontal: EDGE, marginTop: 26 },
  ageBody: { paddingHorizontal: 18, paddingBottom: 18, gap: 14 },
  ageToggleRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  ageToggleLabel: { ...circle.name, fontSize: 16, flex: 1 },
  toggle: { minHeight: 44, justifyContent: 'center' },
  ageRangeRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 12 },
  ageRangeField: { flex: 1, minWidth: 0, gap: 8 },
  ageInput: { backgroundColor: brand.paper, textAlign: 'center' },
  ageDash: { ...circle.words, marginBottom: 16 },

  safeReturnHint: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginHorizontal: EDGE, marginTop: 18 },
  safeReturnHintText: { ...circle.small, flex: 1 },

  list: { paddingHorizontal: EDGE, paddingTop: 22, gap: 4 },
  listTitle: { ...circle.title, marginTop: 14, marginBottom: 2 },
  /** As wide with a ring as without one, so the names stand in one line. */
  faceRoom: { width: avatar.s64, alignItems: 'center' },
  told: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 4 },
  emptyBox: { alignItems: 'flex-start', gap: 16, paddingVertical: 28 },
  nobody: { marginHorizontal: -EDGE },
  tripInviteBanner: { marginTop: 10, paddingRight: 8 },
  tripInviteBannerText: { ...circle.small, fontWeight: '600', color: brand.ink, flex: 1, paddingVertical: 6 },
});
