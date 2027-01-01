/**
 * Activity Center — unified notification & activity feed.
 *
 * Tabs: All / Plans / Trips / Telegraph / Safety / Compass / Pulse / Passport / Hidden Gems / Trust / Admin / Requests
 *
 * What somebody waits for an answer to stands first, then the news by day. Each ActivityCard shows:
 *   the picture it is about or the ticket of its category, title, short body, relative time,
 *   an unread mark, deep-link action button.
 *
 * Supports: mark-all-read, pull-to-refresh, infinite scroll pagination.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, FlatList, ActivityIndicator,
  RefreshControl, ScrollView, Alert, AccessibilityInfo, findNodeHandle, useWindowDimensions,
} from 'react-native';
import { UserAvatarButton } from '../src/components/interaction/UserAvatarButton';
import { UserNameButton } from '../src/components/interaction/UserNameButton';
import { primaryIdentityText, secondaryIdentityText } from '../src/lib/displayIdentity';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { normalizeNotificationRoute } from '../src/lib/notificationRoute.ts';
import { FEED_FOCUS_TTL_MS } from '../src/hooks/usePosts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X, Check, CheckCheck, Bell, Inbox } from 'lucide-react-native';
import { brand, corner, fitDisplay, voice } from '../src/theme/brand.ts';
import { avatar } from '../src/theme/tokens.ts';
import { webState } from '../src/lib/spokenOnWeb.ts';
import { useNotifications } from '../src/hooks/useNotifications';
import { broadcastUnreadCounts } from '../src/hooks/useMessaging';
import { markNotificationsRead } from '../src/services/messaging';
import type { AppNotification, NotificationCategory } from '../src/services/notifications';
import { markNotificationRead, dismissNotification } from '../src/services/notifications.ts';
import { notifyInboxChange } from '../src/services/notificationEvents.ts';
import { useNotificationScope, useNotificationState } from '../src/hooks/useNotificationScope.ts';
import {
  answerFeaturedPermission, featuredRequestOf, findFeaturedRequest,
  type FeaturedLookup, type FeaturedTarget,
} from '../src/services/featuredPermission.ts';
import { useRequests } from '../src/hooks/useRequests';
import { acceptRequest, declineRequest, cancelRequest } from '../src/services/requests'; import { ageRefusalPresentation } from '../src/lib/ageRefusal'; // one line: this file is cited by line
import type { InboxItem } from '../src/services/requests';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse';
import { NotificationCard } from '../src/components/cards/NotificationCard';
import { EmptyState } from '../src/components/ui/EmptyState'; import { ErrorState } from '../src/components/ui/ErrorState.tsx'; import { errorCopy } from '../src/lib/errorCopy.ts';
import { Avatar } from '../src/components/ui/Avatar';
import { TiltHeading } from '../src/components/ui/TiltHeading';
import { PeopleSkeleton, RoundAction, peopleList } from '../src/components/profile/PersonRow.tsx';

// ── Tab definitions ───────────────────────────────────────────────────────────

interface TabDef {
  key: string;
  label: string;
  category?: NotificationCategory;
}

const TABS: TabDef[] = [
  { key: 'all',         label: 'All' },
  { key: 'requests',    label: 'Requests' },
  { key: 'plans',       label: 'Plans',       category: 'plans' },
  { key: 'trips',       label: 'Trips',       category: 'trips' },
  { key: 'telegraph',   label: 'Telegraph',   category: 'telegraph' },
  { key: 'safe_return', label: 'Safety',      category: 'safe_return' },
  { key: 'compass',     label: 'Compass',     category: 'compass' },
  { key: 'pulse',       label: 'Pulse',       category: 'pulse' },
  { key: 'passport',    label: 'Passport',    category: 'passport' },
  { key: 'hidden_gems', label: 'Hidden Gems', category: 'hidden_gems' },
  { key: 'trust',       label: 'Trust',       category: 'trust' },
  { key: 'admin',       label: 'Admin',       category: 'admin' },
];

// ── The days ──────────────────────────────────────────────────────────────────

/** The heading a piece of news stands under. Days are those of the calendar on this phone. */
function dayOf(iso: string, now: Date = new Date()): string {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return 'Earlier';
  if (at >= midnight) return 'Today';
  if (at >= midnight - 86400000) return 'Yesterday';
  return at >= midnight - 6 * 86400000 ? 'This week' : 'Earlier';
}

// ── Featured permission helper ────────────────────────────────────────────────

function isFeaturedPermissionRequest(notification: AppNotification): boolean {
  return (notification as any).eventType === 'featured.permission_request';
}

// ── Notification row: NotificationCard + dismiss overlay ─────────────────────

function ActivityCard({
  notification,
  onMarkRead,
  isCurrent,
  onDismiss,
  onRefresh,
  decisionElsewhere,
}: {
  notification: AppNotification;
  isCurrent: (notification: AppNotification) => boolean;
  onMarkRead: (id: string) => void;
  onDismiss: (id: string) => void;
  onRefresh?: () => void;
  /** The Featured entry panel above is answering this exact request; one decision surface at a time. */
  decisionElsewhere?: boolean;
}) {
  'use no memo'; const isFeaturedReq = isFeaturedPermissionRequest(notification);
  // The exact Featured record the server created. Without it nothing is offered.
  const featured = isFeaturedReq ? featuredRequestOf(notification, notification.userId) : null;
  const [permBusy, setPermBusy] = useState<'accept' | 'decline' | null>(null);
  const [permDone, setPermDone] = useState<'accepted' | 'declined' | 'closed' | null>(null);
  const [permNote, setPermNote] = useState<string | null>(null);
  // State updates after a press, so a second press in the same frame needs a ref.
  const sending = useRef(false);

  const handlePress = useCallback(() => {
    if (!isCurrent(notification)) return;
    if (!notification.readAt) onMarkRead(notification.id);
    const target = normalizeNotificationRoute(notification.actionUrl);
    if (target && !isFeaturedReq) {
      try {
        router.push(target as any);
      } catch {
        Alert.alert('Content unavailable', 'This content is no longer available.', [{ text: 'OK' }]);
      }
    }
  }, [notification, onMarkRead, isFeaturedReq, isCurrent]);

  const handleFeaturedPermission = useCallback(async (action: 'accept' | 'decline') => {
    if (sending.current || !featured || !isCurrent(notification)) return;
    sending.current = true;
    setPermBusy(action);
    setPermNote(null);
    const answer = await answerFeaturedPermission(featured, action, () => isCurrent(notification));
    sending.current = false;
    setPermBusy(null);
    // A changed viewer, session or permission retires this result entirely.
    if (answer === 'stale' || !isCurrent(notification)) return;
    if (answer === 'confirmed') {
      setPermDone(action === 'accept' ? 'accepted' : 'declined');
      onMarkRead(notification.id);
    } else if (answer === 'not_pending') {
      setPermDone('closed');
      setPermNote('This request is no longer pending, so nothing was changed.');
      onRefresh?.();
    } else {
      // Lost or unverified reply: show it plainly and re-read. Never replay.
      setPermNote('Change not confirmed. Refresh and check the request.');
      onRefresh?.();
      Alert.alert(action === 'accept' ? 'Could not accept' : 'Could not decline', 'Change not confirmed. Refresh and check the request.');
    }
  }, [notification, onMarkRead, isCurrent, featured, onRefresh]);

  // Featured permission requests get inline Accept/Decline buttons below the card
  const actionLabel = isFeaturedReq ? undefined : (notification.actionUrl ? 'View' : undefined);
  const onAction = isFeaturedReq ? undefined : (notification.actionUrl ? handlePress : undefined);

  return (
    <View style={styles.cardWrap}>
      <NotificationCard
        notification={notification}
        onPress={handlePress}
        actionLabel={actionLabel}
        onAction={onAction}
      />
      {/* Featured permission inline actions */}
      {isFeaturedReq && decisionElsewhere && (
        <Text style={styles.permDoneText}>Answer this request in the Featured request above.</Text>
      )}
      {isFeaturedReq && !featured && !decisionElsewhere && (
        <Text accessibilityRole="alert" style={styles.permDoneText}>
          This request can't be confirmed, so it can't be answered here.
        </Text>
      )}
      {isFeaturedReq && featured && !permDone && !decisionElsewhere && (
        <View style={styles.permActionsRow}>
          <RoundAction
            label="Decline"
            spoken="Decline Featured permission"
            onPress={() => { void handleFeaturedPermission('decline'); }}
            disabled={permBusy !== null}
            busy={permBusy === 'decline'}
            busyLabel="Sending…"
          />
          <RoundAction
            tone="orange"
            label="Accept"
            spoken="Accept Featured permission"
            onPress={() => { void handleFeaturedPermission('accept'); }}
            disabled={permBusy !== null}
            busy={permBusy === 'accept'}
            busyLabel="Sending…"
          />
        </View>
      )}
      {isFeaturedReq && permDone && permDone !== 'closed' && (
        <View style={styles.permDone}>
          {permDone === 'accepted' ? <Check size={18} color={brand.ink} strokeWidth={2.8} /> : null}
          <Text style={[styles.permDoneText, styles.permDoneBare]}>{permDone === 'accepted' ? 'Accepted' : 'Declined'}</Text>
        </View>
      )}
      {isFeaturedReq && !!permNote && (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.permDoneText}>{permNote}</Text>
      )}
      {/* Dismiss button */}
      <Pressable accessibilityRole="button" accessibilityLabel={`Dismiss notification: ${notification.title}`}
        style={styles.dismissOverlay}
        onPress={() => { if (isCurrent(notification)) onDismiss(notification.id); }}
      >
        <X size={17} color={brand.secondary} strokeWidth={2.2} />
      </Pressable>
    </View>
  );
}

// ── Featured entry: the exact request a toast or push tap named ───────────────

type EntryState = { phase: 'loading' } | { phase: 'found'; row: AppNotification } | { phase: 'none'; reason: Extract<FeaturedLookup, { status: 'unavailable' }>['reason'] };
const ENTRY_LOADING: EntryState = { phase: 'loading' };
const ENTRY_MESSAGE: Record<string, string> = {
  not_found: "This Featured request isn't available any more. It may have been answered, dismissed or expired.",
  conflict: "This request's details don't match, so it can't be answered here.",
  ambiguous: 'More than one Featured request matches this post. Open Admin updates and choose the one you mean.',
  failed: "We couldn't confirm this request. Check your connection and try again.",
  stale: "We couldn't confirm this request. Try again.",
};

function useFeaturedEntry(target: FeaturedTarget | null) {
  const scope = useNotificationScope();
  const [state, update] = useNotificationState<EntryState>(scope, ENTRY_LOADING);
  const key = target ? JSON.stringify(target) : '';
  const seq = useRef(0);
  const live = useRef<AppNotification | null>(null);
  live.current = state.phase === 'found' ? state.row : null;
  const run = useCallback(async () => {
    if (!target || !scope.isCurrent()) return;
    const ticket = ++seq.current;
    update(() => ENTRY_LOADING);
    const res = await findFeaturedRequest(target, () => scope.isCurrent() && ticket === seq.current);
    if (ticket !== seq.current || !scope.isCurrent()) return;
    update(() => res.status === 'found' ? { phase: 'found', row: res.row } : { phase: 'none', reason: res.reason });
  }, [scope, key, update]);
  useEffect(() => { void run(); return () => { seq.current++; }; }, [run]);
  const isCurrent = useCallback((n: AppNotification) => scope.isCurrent() && live.current === n, [scope]);
  const markRead = useCallback(async (id: string) => {
    const ok = await markNotificationRead(id, scope.isCurrent).catch(() => false);
    notifyInboxChange(ok ? { kind: 'read', id } : { kind: 'refresh' });
  }, [scope]);
  const dismiss = useCallback(async (id: string) => {
    const ok = await dismissNotification(id, scope.isCurrent).catch(() => false);
    notifyInboxChange(ok ? { kind: 'dismiss', id } : { kind: 'refresh' });
    if (ok && scope.isCurrent()) update(() => ({ phase: 'none', reason: 'not_found' }));
  }, [scope, update]);
  return { state, run, isCurrent, markRead, dismiss };
}

function FeaturedEntryPanel({ entry, onShowAdmin, onClose }: {
  entry: ReturnType<typeof useFeaturedEntry>; onShowAdmin: () => void; onClose: () => void;
}) {
  const ref = useRef<View>(null);
  const { state } = entry;
  // Move screen-reader focus to the result once it is known.
  useEffect(() => {
    if (state.phase === 'loading') return;
    const handle = findNodeHandle(ref.current);
    if (handle) AccessibilityInfo.setAccessibilityFocus(handle);
  }, [state.phase]);
  return (
    <View ref={ref} testID="featured-entry-panel" accessible={state.phase !== 'found'} accessibilityLiveRegion="polite" style={styles.entryPanel}>
      <View style={styles.entryHeader}>
        <Text accessibilityRole="header" style={styles.entryTitle}>Featured request</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close Featured request" onPress={onClose} style={({ pressed }) => [styles.entryClose, pressed && styles.pressed]}>
          <X size={20} color={brand.ink} strokeWidth={2.2} />
        </Pressable>
      </View>
      {state.phase === 'loading' && (
        <View style={styles.entryRow}>
          <ActivityIndicator color={brand.ink} accessibilityLabel="Checking this request" />
          <Text style={styles.entryText}>Checking this request…</Text>
        </View>
      )}
      {state.phase === 'found' && (
        <ActivityCard
          notification={state.row}
          isCurrent={entry.isCurrent}
          onMarkRead={entry.markRead}
          onDismiss={entry.dismiss}
          onRefresh={entry.run}
        />
      )}
      {state.phase === 'none' && (
        <View>
          <Text accessibilityRole="alert" style={styles.entryText}>{ENTRY_MESSAGE[state.reason]}</Text>
          <View style={styles.entryButtons}>
            {(state.reason === 'failed' || state.reason === 'stale') && (
              <Pressable accessibilityRole="button" style={({ pressed }) => [styles.entryButton, styles.entryButtonMain, pressed && styles.pressed]} onPress={entry.run}>
                <Text style={[styles.buttonText, styles.onInk]}>Try again</Text>
              </Pressable>
            )}
            <Pressable accessibilityRole="button" style={({ pressed }) => [styles.entryButton, pressed && styles.pressed]} onPress={onShowAdmin}>
              <Text style={styles.buttonText}>Open Admin updates</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function ActivityCenter() {
  const insets = useSafeAreaInsets();
  const navBarScrollHandler = useNavBarScrollHandler();
  const [activeTab, setActiveTab] = useState('all');
  const tabScrollRef = useRef<ScrollView>(null);
  const lastMarkedReadAt = useRef<Record<string, number>>({});

  const params = useLocalSearchParams<{ featuredRequest?: string | string[]; featuredPost?: string | string[] }>();
  const one = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v) || null;
  const requestParam = one(params.featuredRequest);
  const postParam = one(params.featuredPost);
  const entryTarget = useMemo<FeaturedTarget | null>(
    () => requestParam ? { notificationId: requestParam } : postParam ? { postId: postParam } : null,
    [requestParam, postParam]);
  const entry = useFeaturedEntry(entryTarget);
  const closeEntry = useCallback(() => router.setParams({ featuredRequest: undefined, featuredPost: undefined } as never), []);

  const activeTabDef = TABS.find((t) => t.key === activeTab) ?? TABS[0];
  const { notifications, loading, loadingMore, moreFailed, unreadCount, reload, loadMore, markRead, markAllRead, dismiss, pending, error, isCurrent } =
    useNotifications(activeTabDef.category ? { category: activeTabDef.category } : {});
  const { incoming: incomingRequests, outgoing: sentRequests = [], loading: reqLoading, reload: reloadRequests, error: reqError, isCurrent: requestsCurrent, scope } = useRequests();

  // Stamp the notifications inbox as viewed once per focus. The tab badge is
  // driven by profiles.notifications_inbox_viewed_at (via useUnreadCounts),
  // which only this endpoint advances — without it the badge never clears.
  // Refresh on both outcomes. An unacknowledged stamp must not erase a measured badge.
  const badgeOwner = useRef(scope);
  useFocusEffect(useCallback(() => {
    if (!scope?.isCurrent()) return;
    const owner = scope.owner!;
    if (!badgeOwner.current?.isCurrent()) lastMarkedReadAt.current = {};
    badgeOwner.current = scope;
    void markNotificationsRead(owner).catch(() => null).then(() => {
      if (owner.isCurrent()) broadcastUnreadCounts(null);
    });
  }, [scope]));

  useFocusEffect(useCallback(() => {
    if (activeTab === 'requests' || !unreadCount || loading || error || pending) return;
    if (Date.now() - (lastMarkedReadAt.current[activeTab] ?? 0) < FEED_FOCUS_TTL_MS) return;
    const timer = setTimeout(() => {
      if (!isCurrent()) return;
      lastMarkedReadAt.current[activeTab] = Date.now();
      void markAllRead(activeTabDef.category);
    }, 800);
    return () => clearTimeout(timer);
  }, [activeTab, unreadCount, loading, error, pending, markAllRead, isCurrent, activeTabDef.category]));

  const retryPage = activeTab !== 'requests' && moreFailed && !loadingMore && !!error;
  const problem = activeTab === 'requests' ? reqError : moreFailed ? null : error;
  const handleTabPress = useCallback((tabKey: string) => {
    setActiveTab(tabKey);
  }, []);

  const { width, fontScale } = useWindowDimensions();
  const [room, setRoom] = useState(Math.min(width, 720));
  const headline = Math.round(fitDisplay(['Activity Center'], room - 40, 50) / Math.max(1, Math.min(fontScale, 1.3)));

  const sharedHeader = (
    <View onLayout={(event) => setRoom(event.nativeEvent.layout.width)}>
      <View style={[styles.bar, { paddingTop: insets.top + 12 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close notifications" onPress={() => returnToPreviousScreen('/')} style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
          <X size={22} color={brand.ink} strokeWidth={2.3} />
        </Pressable>
        <View style={{ flex: 1 }} />
        {!!pending && <ActivityIndicator accessible color={brand.ink} accessibilityLabel="Updating notifications" />}
        {activeTab !== 'requests' && unreadCount > 0 && (
          <Pressable accessibilityRole="button"
            disabled={!!pending}
            style={({ pressed }) => [styles.markAllBtn, pressed && styles.pressed]}
            onPress={() => markAllRead(activeTabDef.category)}
          >
            <CheckCheck size={18} color={brand.ink} strokeWidth={2.3} />
            <Text style={styles.buttonText}>Mark all read</Text>
          </Pressable>
        )}
      </View>
      <TiltHeading inline lead="Activity" accent="Center" size={headline} accentColor={brand.strong} style={styles.headline} />
      <ScrollView
        ref={tabScrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabBar}
        // A mouse does not pull a row sideways: with room for it, all of them stand there, in two lines.
        contentContainerStyle={[styles.tabBarContent, room >= 700 && { width: room, flexWrap: 'wrap' }]}
      >
        {TABS.map((tab) => {
          const isActive = activeTab === tab.key;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(isActive) }} {...webState({ selected: isActive })}
              key={tab.key}
              style={({ pressed }) => [styles.tab, isActive && styles.tabActive, pressed && styles.pressed]}
              onPress={() => handleTabPress(tab.key)}
            >
              <Text style={[styles.tabText, isActive && styles.tabTextActive]}>
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {entryTarget && (
        <FeaturedEntryPanel
          entry={entry}
          onClose={closeEntry}
          onShowAdmin={() => { setActiveTab('admin'); closeEntry(); }}
        />
      )}
      {/* Over the news that are still here. Where nothing is here, the failure takes the page: below. */}
      {!!problem && activeTab !== 'requests' && notifications.length > 0 && (
        <View style={styles.problem}>
          <Text accessibilityRole="alert" style={styles.problemText}>{problem}</Text>
          <Pressable accessibilityRole="button" style={({ pressed }) => [styles.entryButton, styles.entryButtonMain, pressed && styles.pressed]} onPress={reload}>
            <Text style={[styles.buttonText, styles.onInk]}>Try again</Text>
          </Pressable>
        </View>
      )}
      {activeTab === 'all' && !reqError && (
        <WaitingForYou items={incomingRequests} reading={reqLoading} onReload={reloadRequests} isCurrent={requestsCurrent} onSeeAll={() => handleTabPress('requests')} />
      )}
    </View>
  );

  return (
    <View style={peopleList.page}>
      {/* Content */}
      {activeTab === 'requests' ? (
        <SocialRequestsPane
          items={[...incomingRequests, ...sentRequests.filter(item =>
            item.type === 'trip_invite' && item.direction === 'outgoing' && item.status === 'invited')]}
          loading={reqLoading}
          onReload={reloadRequests}
          isCurrent={requestsCurrent}
          failed={reqError}
          headerComponent={sharedHeader}
        />
      ) : loading && notifications.length === 0 ? (
        <View style={{ flex: 1 }}>
          {sharedHeader}
          <PeopleSkeleton label="Loading notifications" rows={5} />
        </View>
      ) : (
        <FlatList
          ListHeaderComponent={sharedHeader}
          data={notifications}
          keyExtractor={(n) => n.id}
          renderItem={({ item, index }) => {
            const day = dayOf(item.createdAt), before = index > 0 ? dayOf(notifications[index - 1]!.createdAt) : null;
            return (
              <>
                {day !== before && <Text accessibilityRole="header" style={[styles.day, index === 0 && styles.firstDay]}>{day}</Text>}
                <ActivityCard
                  notification={item}
                  onMarkRead={markRead}
                  isCurrent={isCurrent}
                  onDismiss={dismiss}
                  onRefresh={reload}
                  decisionElsewhere={entry.state.phase === 'found' && entry.state.row.id === item.id}
                />
              </>
            );
          }}
          contentContainerStyle={[
            styles.listContent,
            notifications.length === 0 && { flexGrow: 1 },
          ]}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={reload}
              tintColor={brand.orange}
            />
          }
          onEndReached={moreFailed ? undefined : loadMore}
          onEndReachedThreshold={0.3}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={
            <>
              {loadingMore && (
                <View style={styles.footer}>
                  <ActivityIndicator size="small" color={brand.ink} />
                </View>
              )}
              {retryPage && (
                <View style={styles.footer}>
                  <Text accessibilityRole="alert" style={styles.problemText}>{error}</Text>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [styles.entryButton, styles.entryButtonMain, pressed && styles.pressed]} onPress={loadMore}>
                    <Text style={[styles.buttonText, styles.onInk]}>Retry loading more</Text>
                  </Pressable>
                </View>
              )}
              <NavBarFiller />
            </>
          }
          ListEmptyComponent={problem ? <ErrorState alert message={problem} onRetry={reload} /> : error ? null :
            <EmptyState
              icon={Bell}
              title={activeTab === 'all' && !reqError && incomingRequests.length > 0 ? 'Nothing else yet' : 'All caught up'}
              description={
                activeTabDef.label.toLowerCase() === 'all'
                  ? 'No notifications yet.'
                  : `No ${activeTabDef.label.toLowerCase()} notifications yet.`
              }
            />
          }
        />
      )}
    </View>
  );
}

// ── Social requests pane ──────────────────────────────────────────────────────

const REQUEST_TYPE_LABEL: Record<string, string> = {
  friend_request: 'Friend request',
  circle_invite:  'Circle invite',
  trip_invite:    'Trip invite',
};

/** Answers requests one at a time. The strip over the news and the list of requests both use it. */
function useAnswers(onReload: () => void, isCurrent: () => boolean, held = false) {
  const [busy, setBusy] = useState<{item:InboxItem; action:'accept'|'decline'|'cancel'} | null>(null);
  const submitting = useRef(false);

  async function respond(item: InboxItem, action: 'accept'|'decline'|'cancel') {
    if (!isCurrent() || submitting.current) return;
    if (item.type === 'trip_invite' && !item.invitationRevision) {
      Alert.alert('Refresh invitations', 'Reopen the invitation before responding.');
      onReload();
      return;
    }
    submitting.current = true;
    setBusy({item,action});
    const send = action === 'accept' ? acceptRequest : action === 'decline' ? declineRequest : cancelRequest;
    const res = item.type === 'trip_invite'
      ? await send(item.type,item.id,{invitationRevision:item.invitationRevision,isCurrent,
          ...(action === 'cancel' ? {inviteeId:item.actor?.id} : {})})
      : await send(item.type,item.id);
    submitting.current = false;
    setBusy(null);
    if (!isCurrent()) return;
    if (res.ok) {
      onReload();
      return;
    }
    if (action !== 'accept') {
      Alert.alert(action === 'cancel' ? 'Cancellation not confirmed' : 'Decline not confirmed',
        errorCopy(res.message, 'Refresh or try again.'));
      return;
    }
    // census-trust §31 (TV-5b). The age branch used to test
    // `res.reason === 'age_not_eligible'` — but that is the ERROR code; the
    // reason is `below_min_age`, `above_max_age`, `not_verified_adult` or
    // `dob_missing`. So every age refusal but dob_missing landed in an alert
    // titled "Error", and the verified-minor refusal was never named.
    const age = ageRefusalPresentation(res.reason, res.message, 'circle');
    if (age) {
      const action = age.action;
      Alert.alert(
        age.title,
        age.body,
        action
          ? [
              { text: 'Not now', style: 'cancel' },
              { text: action.label, onPress: () => { if (isCurrent()) router.push(action.route as any); } },
            ]
          : undefined,
      );
      return;
    }
    Alert.alert('There was a problem', errorCopy(res.message, 'Could not accept request.'));
  }

  return { busy, held: held || busy !== null, respond };
}

type Answers = ReturnType<typeof useAnswers>;

/** One request, with its buttons. `dark` is the strip over the news, which lies on ink. */
function RequestCard({ item, answers: { busy, held, respond }, dark = false }: { item: InboxItem; answers: Answers; dark?: boolean }) {
  const isBusy = busy?.item === item;
  const sent = item.type === 'trip_invite' && item.direction === 'outgoing';
  const beside = secondaryIdentityText({ name: item.actor?.name, handle: item.actor?.handle });
  // Several of these stand on one page, so a button says whose request it answers.
  const from = primaryIdentityText({ name: item.actor?.name, handle: item.actor?.handle }, '');
  const which = `${(REQUEST_TYPE_LABEL[item.type] ?? 'request').toLowerCase()}${from ? ` from ${from}` : ''}`;
  return (
    <View style={[srStyles.card, dark && srStyles.cardDark]}>
      <View style={srStyles.headerRow}>
        <UserAvatarButton
          userId={item.actor?.id ?? ''}
          handle={item.actor?.handle}
          avatarUrl={item.actor?.avatarUrl}
          size={64}
          disabled={!item.actor?.id}
        >
          <Avatar uri={item.actor?.avatarUrl} name={primaryIdentityText(item.actor)} size={64} style={srStyles.face} />
        </UserAvatarButton>
        <View style={srStyles.words}>
          <UserNameButton
            userId={item.actor?.id ?? ''}
            handle={item.actor?.handle}
            displayName={item.actor?.name}
            style={[srStyles.name, dark && srStyles.light]}
            numberOfLines={2}
            disabled={!item.actor?.id}
          />
          {beside ? <Text style={[srStyles.quiet, dark && srStyles.quietDark]} numberOfLines={1}>{beside}</Text> : null}
          <Text style={[srStyles.kind, dark && srStyles.kindDark]}>
            {sent ? 'Trip invite sent' : REQUEST_TYPE_LABEL[item.type] ?? item.type}
          </Text>
          {item.targetName ? <Text style={[srStyles.target, dark && srStyles.light]} numberOfLines={2}>{item.targetName}</Text> : null}
        </View>
      </View>
      <View style={srStyles.actions}>
        {sent ? (
          <Pressable
            accessibilityRole="button" accessibilityLabel={`Cancel invitation${from ? ` to ${from}` : ''}`} accessibilityState={{ busy: isBusy }} {...webState({ busy: isBusy })}
            style={({ pressed }) => [srStyles.btn, dark ? srStyles.btnDark : srStyles.btnSoft, held && srStyles.waiting, pressed && styles.pressed]}
            onPress={() => respond(item,'cancel')}
            disabled={held}
          >
            {isBusy && <ActivityIndicator size="small" color={dark ? brand.paper : brand.ink} />}
            <Text style={[styles.buttonText, dark && srStyles.light]}>Cancel invitation</Text>
          </Pressable>
        ) : <>
        <Pressable
          accessibilityRole="button" accessibilityLabel={`Accept ${which}`} accessibilityState={{ busy: isBusy && busy?.action === 'accept' }} {...webState({ busy: isBusy && busy?.action === 'accept' })}
          style={({ pressed }) => [srStyles.btn, srStyles.btnAccept, held && srStyles.waiting, pressed && styles.pressed]}
          onPress={() => respond(item,'accept')}
          disabled={held}
        >
          {isBusy && busy?.action === 'accept' && <ActivityIndicator size="small" color={brand.ink} />}
          <Text style={styles.buttonText}>Accept</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button" accessibilityLabel={`Decline ${which}`} accessibilityState={{ busy: isBusy && busy?.action === 'decline' }} {...webState({ busy: isBusy && busy?.action === 'decline' })}
          style={({ pressed }) => [srStyles.btn, dark ? srStyles.btnDark : srStyles.btnSoft, held && srStyles.waiting, pressed && styles.pressed]}
          onPress={() => respond(item,'decline')}
          disabled={held}
        >
          {isBusy && busy?.action === 'decline' && <ActivityIndicator size="small" color={dark ? brand.paper : brand.ink} />}
          <Text style={[styles.buttonText, dark && srStyles.light]}>Decline</Text>
        </Pressable>
        </>}
      </View>
    </View>
  );
}

/** How many requests stand over the news before the rest is one press away. */
const STRIP = 2;

/** The requests that wait for an answer, over the news of the "All" tab. */
function WaitingForYou({ items, reading, onReload, isCurrent, onSeeAll }: { items: InboxItem[]; /** They are being read again, and one may have its answer already. */ reading: boolean; onReload: () => void; isCurrent: () => boolean; onSeeAll: () => void }) {
  const answers = useAnswers(onReload, isCurrent, reading);
  if (items.length === 0) return null;
  return (
    <View style={srStyles.strip}>
      <Text accessibilityRole="header" style={srStyles.stripTitle}>Waiting for you</Text>
      {items.slice(0, STRIP).map((item) => <RequestCard key={item.id} item={item} answers={answers} dark />)}
      {items.length > STRIP && (
        <Pressable accessibilityRole="button" onPress={onSeeAll} style={({ pressed }) => [srStyles.seeAll, pressed && styles.pressed]}>
          <Text style={styles.buttonText}>{`See all ${items.length} requests`}</Text>
        </Pressable>
      )}
    </View>
  );
}

function SocialRequestsPane({
  items,
  loading,
  onReload,
  isCurrent, failed,
  headerComponent,
}: {
  items: InboxItem[];
  loading: boolean;
  onReload: () => void;
  isCurrent: () => boolean;
  /** Why they could not be read, or nothing. */
  failed: string | null | undefined;
  headerComponent?: React.ReactNode;
}) {
  const answers = useAnswers(onReload, isCurrent);
  const navBarScrollHandler = useNavBarScrollHandler();

  if (loading) {
    return (
      <View style={{ flex: 1 }}>
        {headerComponent}
        <PeopleSkeleton label="Loading requests" rows={4} />
      </View>
    );
  }

  if (failed) {
    return (
      <ScrollView onScroll={navBarScrollHandler} scrollEventThrottle={16}>
        {headerComponent}
        <ErrorState alert message={failed} onRetry={onReload} />
        <NavBarFiller />
      </ScrollView>
    );
  }
  if (items.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        {headerComponent}
        <EmptyState
          icon={Inbox}
          title="No pending requests"
          description="Friend requests, circle invites, and trip invites will appear here."
        />
      </View>
    );
  }

  const isSent = (item: InboxItem) => item.type === 'trip_invite' && item.direction === 'outgoing';
  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.id}
      contentContainerStyle={styles.listContent}
      onScroll={navBarScrollHandler}
      scrollEventThrottle={16}
      ListHeaderComponent={headerComponent ? <>{headerComponent}</> : undefined}
      ListFooterComponent={<NavBarFiller />}
      refreshControl={
        <RefreshControl refreshing={loading} onRefresh={onReload} tintColor={brand.orange} />
      }
      renderItem={({ item, index }) => {
        const opens = index === 0 || isSent(items[index - 1]!) !== isSent(item);
        return (
          <>
            {opens && <Text accessibilityRole="header" style={[styles.day, index === 0 && styles.firstDay]}>{isSent(item) ? 'Sent by you' : 'Waiting for you'}</Text>}
            <RequestCard item={item} answers={answers} />
          </>
        );
      }}
    />
  );
}

const srStyles = StyleSheet.create({
  card: { paddingHorizontal: 20, paddingVertical: 14, gap: 12 },
  cardDark: { paddingHorizontal: 0, paddingVertical: 0 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  face: { backgroundColor: brand.tint },
  words: { flex: 1, minWidth: 0, gap: 1 },
  name: { ...voice.card, color: brand.ink },
  light: { color: brand.paper },
  quiet: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  quietDark: { color: brand.onInk },
  kind: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.strong },
  kindDark: { color: brand.accent },
  target: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  btn: { flexGrow: 1, flexBasis: 120, minHeight: 50, borderRadius: 25, paddingHorizontal: 18, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  btnAccept: { backgroundColor: brand.orange },
  btnSoft: { backgroundColor: brand.soft },
  btnDark: { backgroundColor: brand.inkLine },
  waiting: { opacity: 0.55 },
  strip: { marginHorizontal: 12, marginTop: 8, marginBottom: 6, padding: 20, gap: 24, borderRadius: corner.card, backgroundColor: brand.ink },
  stripTitle: { ...voice.section, color: brand.paper },
  seeAll: { minHeight: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20, backgroundColor: brand.paper },
});

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 20, gap: 12, minHeight: 56 },
  close: { width: avatar.s44, height: avatar.s44, borderRadius: 22, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  headline: { paddingHorizontal: 20, paddingTop: 16 },
  markAllBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 17, paddingVertical: 10, borderRadius: 22, backgroundColor: brand.soft },
  buttonText: { ...voice.button, color: brand.ink },
  onInk: { color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  problem: { marginHorizontal: 20, marginTop: 10, gap: 12, alignItems: 'flex-start' },
  problemText: { ...voice.card, fontSize: 19, lineHeight: 24, color: brand.ink },
  tabBar: { flexGrow: 0 },
  tabBarContent: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 10, gap: 8 },
  tab: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, paddingVertical: 9, borderRadius: 22, backgroundColor: brand.soft },
  tabActive: { backgroundColor: brand.ink },
  tabText: { ...voice.button, fontSize: 15, color: brand.ink },
  tabTextActive: { color: brand.paper },
  listContent: { paddingBottom: 24 },
  day: { ...voice.section, color: brand.ink, paddingHorizontal: 20, paddingTop: 30, paddingBottom: 6 },
  firstDay: { paddingTop: 18 },
  // Wrapper that positions the dismiss button over the shared NotificationCard
  cardWrap: { position: 'relative' },
  dismissOverlay: { position: 'absolute', top: 6, right: 6, width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center', zIndex: 1 },
  entryPanel: { marginHorizontal: 12, marginTop: 6, marginBottom: 6, paddingHorizontal: 20, paddingVertical: 18, gap: 12, borderRadius: corner.card, backgroundColor: brand.soft },
  entryHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  entryTitle: { ...voice.card, color: brand.ink, flexShrink: 1 },
  entryClose: { width: avatar.s44, height: avatar.s44, marginVertical: -8, marginRight: -12, alignItems: 'center', justifyContent: 'center' },
  entryRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  entryButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingTop: 14 },
  entryButton: { minHeight: 48, justifyContent: 'center', borderRadius: 24, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: brand.paper },
  entryButtonMain: { backgroundColor: brand.ink },
  entryText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.25, color: brand.secondary, flexShrink: 1 },
  permActionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingLeft: 90, paddingRight: 20, paddingBottom: 12 },
  permDoneText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, paddingLeft: 90, paddingRight: 20, paddingBottom: 12 },
  permDone: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingLeft: 90, paddingRight: 20, paddingBottom: 12 },
  permDoneBare: { paddingLeft: 0, paddingRight: 0, paddingBottom: 0, flexShrink: 1 },
  footer: { paddingHorizontal: 20, paddingVertical: 28, gap: 12, alignItems: 'center' },
});
