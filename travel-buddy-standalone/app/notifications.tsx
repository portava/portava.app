/**
 * Activity Center — unified notification & activity feed.
 *
 * Tabs: All / Plans / Trips / Telegraph / Safety / Compass / Pulse / Passport / Hidden Gems / Trust / Admin / Requests
 *
 * Each ActivityCard shows:
 *   category icon, title, short body, relative time,
 *   unread dot, priority badge, deep-link action button.
 *
 * Supports: mark-all-read, pull-to-refresh, infinite scroll pagination.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, FlatList, ActivityIndicator,
  RefreshControl, ScrollView, Alert, Linking, AccessibilityInfo, findNodeHandle,
} from 'react-native';
import { UserAvatarButton } from '../src/components/interaction/UserAvatarButton';
import { UserNameButton } from '../src/components/interaction/UserNameButton';
import { secondaryIdentityText } from '../src/lib/displayIdentity';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { normalizeNotificationRoute } from '../src/lib/notificationRoute.ts';
import { FEED_FOCUS_TTL_MS } from '../src/hooks/usePosts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X, CheckCheck, UserCheck, UserMinus, Bell, Inbox } from 'lucide-react-native';
import { color, space, type as t, radius, shadow } from '../src/theme/tokens';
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
import { EmptyState } from '../src/components/ui/EmptyState'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { formatDate, justNow, formatAgo, tr } from '../src/i18n/index.ts';

// ── Tab definitions ───────────────────────────────────────────────────────────

interface TabDef {
  key: string;
  label: string;
  category?: NotificationCategory; empty?: string; // what the tab says when it has nothing
}

const TABS: TabDef[] = [
  { key: 'all',         label: tr('common.all') },
  { key: 'requests',    label: tr('ui.requests') },
  { key: 'plans',       label: tr('ui.plans'),       category: 'plans', empty: tr('ui.noPlansNotificationsYet') },
  { key: 'trips',       label: tr('ui.trips'),       category: 'trips', empty: tr('ui.noTripsNotificationsYet') },
  { key: 'telegraph',   label: tr('ui.telegraph'),   category: 'telegraph', empty: tr('ui.noTelegraphNotificationsYet') },
  { key: 'safe_return', label: tr('ui.safety'),      category: 'safe_return', empty: tr('ui.noSafetyNotificationsYet') },
  { key: 'compass',     label: tr('ui.compass'),     category: 'compass', empty: tr('ui.noCompassNotificationsYet') },
  { key: 'pulse',       label: tr('ui.pulse'),       category: 'pulse', empty: tr('ui.noPulseNotificationsYet') },
  { key: 'passport',    label: tr('ui.passport'),    category: 'passport', empty: tr('ui.noPassportNotificationsYet') },
  { key: 'hidden_gems', label: tr('ui.hiddenGems'), category: 'hidden_gems', empty: tr('ui.noHiddenGemsNotificationsYet') },
  { key: 'trust',       label: tr('ui.trust'),       category: 'trust', empty: tr('ui.noTrustNotificationsYet') },
  { key: 'admin',       label: tr('ui.admin'),       category: 'admin', empty: tr('ui.noAdminNotificationsYet') },
];

// ── Visual helpers ────────────────────────────────────────────────────────────

const CATEGORY_ICONS: Record<string, string> = {
  plans:       '📋',
  trips:       '✈️',
  telegraph:   '💬',
  safe_return: '🛡️',
  location:    '📍',
  trip_crew:   '👥',
  compass:     '🧭',
  pulse:       '🌍',
  passport:    '📘',
  hidden_gems: '💎',
  trust:       '⭐',
  airport:     '🏔️',
  admin:       '⚠️',
  media:       '🏆',
};

// ── Featured permission helper ────────────────────────────────────────────────

function isFeaturedPermissionRequest(notification: AppNotification): boolean {
  return (notification as any).eventType === 'featured.permission_request';
}

const PRIORITY_BADGE: Record<string, { bg: string; text: string; label: string } | null> = {
  urgent:    { bg: '#FEE2E2', text: '#DC2626', label: tr('ui.urgent') },
  important: { bg: '#FEF3C7', text: '#92400E', label: tr('ui.important') },
  normal:    null,
  low:       null,
};

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return justNow();
  if (mins < 60) return formatAgo(mins, 'minute');
  const hours = Math.floor(diff / 3600000);
  if (hours < 24) return formatAgo(hours, 'hour');
  const days = Math.floor(diff / 86400000);
  if (days < 30) return formatAgo(days, 'day');
  return formatDate(iso);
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
        Alert.alert(tr('ui.contentUnavailable'), tr('ui.thisContentNoLongerAvailable'), [{ text: tr('common.ok') }]);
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
      setPermNote(tr('ui.thisRequestNoLongerPendingSoNothing'));
      onRefresh?.();
    } else {
      // Lost or unverified reply: show it plainly and re-read. Never replay.
      setPermNote(tr('ui.changeNotConfirmedRefreshCheckRequest'));
      onRefresh?.();
      Alert.alert(action === 'accept' ? tr('ui.couldNotAccept') : tr('ui.couldNotDecline'), tr('ui.changeNotConfirmedRefreshCheckRequest'));
    }
  }, [notification, onMarkRead, isCurrent, featured, onRefresh]);

  // Featured permission requests get inline Accept/Decline buttons below the card
  const actionLabel = isFeaturedReq ? undefined : (notification.actionUrl ? tr('ui.view') : undefined);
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
        <Text style={styles.permDoneText}>{tr('ui.answerRequestFeaturedRequestAbove')}</Text>
      )}
      {isFeaturedReq && !featured && !decisionElsewhere && (
        <Text accessibilityRole="alert" style={styles.permDoneText}>
          {tr('ui.thisRequestCantConfirmedSoCantAnswered')}
        </Text>
      )}
      {isFeaturedReq && featured && !permDone && !decisionElsewhere && (
        <View style={styles.permActionsRow}>
          <Pressable
            style={[styles.permBtn, styles.permBtnDecline]}
            onPress={() => handleFeaturedPermission('decline')}
            disabled={permBusy !== null}
            accessibilityRole="button"
            accessibilityLabel={tr('ui.declineFeaturedPermission')}
            accessibilityState={{ disabled: permBusy !== null, busy: permBusy === 'decline' }}
            hitSlop={4}
          >
            <Text style={styles.permBtnDeclineText}>{permBusy === 'decline' ? tr('common.sending') : tr('common.decline')}</Text>
          </Pressable>
          <Pressable
            style={[styles.permBtn, styles.permBtnAccept]}
            onPress={() => handleFeaturedPermission('accept')}
            disabled={permBusy !== null}
            accessibilityRole="button"
            accessibilityLabel={tr('ui.acceptFeaturedPermission')}
            accessibilityState={{ disabled: permBusy !== null, busy: permBusy === 'accept' }}
            hitSlop={4}
          >
            <Text style={styles.permBtnAcceptText}>{permBusy === 'accept' ? tr('common.sending') : tr('common.accept')}</Text>
          </Pressable>
        </View>
      )}
      {isFeaturedReq && permDone && permDone !== 'closed' && (
        <Text style={styles.permDoneText}>
          {permDone === 'accepted' ? tr('ui.accepted') : tr('ui.declined')}
        </Text>
      )}
      {isFeaturedReq && !!permNote && (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.permDoneText}>{permNote}</Text>
      )}
      {/* Dismiss button */}
      <Pressable accessibilityRole="button" accessibilityLabel={tr('ui.dismissNotification', { title: notification.title })}
        style={styles.dismissOverlay}
        onPress={() => { if (isCurrent(notification)) onDismiss(notification.id); }}
        hitSlop={8}
      >
        <X size={14} color={color.faint} />
      </Pressable>
    </View>
  );
}

// ── Featured entry: the exact request a toast or push tap named ───────────────

type EntryState = { phase: 'loading' } | { phase: 'found'; row: AppNotification } | { phase: 'none'; reason: Extract<FeaturedLookup, { status: 'unavailable' }>['reason'] };
const ENTRY_LOADING: EntryState = { phase: 'loading' };
const ENTRY_MESSAGE: Record<string, string> = {
  not_found: tr('ui.thisFeaturedRequestIsntAvailableAny'),
  conflict: tr('ui.thisRequestsDetailsDontMatchSoCant'),
  ambiguous: tr('ui.moreThanOneFeaturedRequestMatchesPost'),
  failed: tr('ui.weCouldntConfirmRequestCheckConnection'),
  stale: tr('ui.weCouldntConfirmRequestTryAgain'),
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
        <Text accessibilityRole="header" style={styles.entryTitle}>{tr('ui.featuredRequest')}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('ui.closeFeaturedRequest')} hitSlop={8} onPress={onClose}>
          <X size={16} color={color.mute} />
        </Pressable>
      </View>
      {state.phase === 'loading' && (
        <View style={styles.entryRow}>
          <ActivityIndicator accessibilityLabel={tr('ui.checkingThisRequest')} />
          <Text style={[styles.entryText, { flexShrink: 1 }]}>{tr('ui.checkingThisRequest2')}</Text>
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
          <View style={styles.entryRow}>
            {(state.reason === 'failed' || state.reason === 'stale') && (
              <Pressable accessibilityRole="button" hitSlop={8} onPress={entry.run}>
                <Text style={styles.markAllBtnText}>{tr('common.tryAgain')}</Text>
              </Pressable>
            )}
            <Pressable accessibilityRole="button" hitSlop={8} onPress={onShowAdmin}>
              <Text style={styles.markAllBtnText}>{tr('ui.openAdminUpdates')}</Text>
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

  const sharedHeader = (
    <View>
      <View style={[styles.header, { paddingTop: insets.top + space.md }]}>
        <Text style={styles.headerTitle}>{tr('ui.activityCenter')}</Text>
        <View style={{ flex: 1 }} />
        {!!pending && <ActivityIndicator accessibilityLabel={tr('ui.updatingNotifications')} />}
        {activeTab !== 'requests' && unreadCount > 0 && (
          <Pressable
            disabled={!!pending}
            style={styles.markAllBtn}
            onPress={() => markAllRead(activeTabDef.category)}
            hitSlop={8}
          >
            <CheckCheck size={16} color={color.deep} />
            <Text style={[styles.markAllBtnText, { flexShrink: 1 }]}>{tr('ui.markAllRead')}</Text>
          </Pressable>
        )}
        <Pressable accessibilityRole="button" accessibilityLabel={tr('ui.closeNotifications')} onPress={() => router.back()} hitSlop={8} style={{ marginStart: space.md }}>
          <X size={24} color={color.ink} />
        </Pressable>
      </View>
      <ScrollView
        ref={tabScrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabBar}
        contentContainerStyle={styles.tabBarContent}
      >
        {TABS.map((tab) => {
          const isActive = activeTab === tab.key;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(isActive) }}
              key={tab.key}
              style={[styles.tab, isActive && styles.tabActive]}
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
      {!!problem && (
        <View style={styles.header}>
          <Text accessibilityRole="alert" style={{flex: 1}}>{problem}</Text>
          <Pressable accessibilityRole="button" hitSlop={8} onPress={activeTab === 'requests' ? reloadRequests : reload}>
            <Text style={styles.markAllBtnText}>{tr('common.retry')}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      {/* Content */}
      {activeTab === 'requests' ? (
        <SocialRequestsPane
          items={[...incomingRequests, ...sentRequests.filter(item =>
            item.type === 'trip_invite' && item.direction === 'outgoing' && item.status === 'invited')]}
          loading={reqLoading}
          onReload={reloadRequests}
          isCurrent={requestsCurrent}
          failed={!!reqError}
          headerComponent={sharedHeader}
        />
      ) : loading && notifications.length === 0 ? (
        <View style={{ flex: 1 }}>
          {sharedHeader}
          <View style={styles.center}>
            <ActivityIndicator size="large" color={color.signal} />
          </View>
        </View>
      ) : (
        <FlatList
          ListHeaderComponent={sharedHeader}
          data={notifications}
          keyExtractor={(n) => n.id}
          renderItem={({ item }) => (
            <ActivityCard
              notification={item}
              onMarkRead={markRead}
              isCurrent={isCurrent}
              onDismiss={dismiss}
              onRefresh={reload}
              decisionElsewhere={entry.state.phase === 'found' && entry.state.row.id === item.id}
            />
          )}
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          contentContainerStyle={[
            styles.listContent,
            notifications.length === 0 && { flex: 1 },
          ]}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={reload}
              tintColor={color.signal}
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
                  <ActivityIndicator size="small" color={color.mute} />
                </View>
              )}
              {retryPage && (
                <View style={styles.footer}>
                  <Text accessibilityRole="alert">{error}</Text>
                  <Pressable accessibilityRole="button" hitSlop={8} onPress={loadMore}>
                    <Text style={styles.markAllBtnText}>{tr('ui.retryLoadingMore')}</Text>
                  </Pressable>
                </View>
              )}
              <NavBarFiller />
            </>
          }
          ListEmptyComponent={error ? null :
            <EmptyState
              icon={Bell}
              title={tr('ui.allCaughtUp')}
              description={
                activeTab === 'all'
                  ? tr('ui.noNotificationsYet')
                  : activeTabDef.empty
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
  friend_request: tr('ui.friendRequest'),
  circle_invite:  tr('ui.circleInvite'),
  trip_invite:    tr('ui.tripInvite'),
};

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
  failed: boolean;
  headerComponent?: React.ReactNode;
}) {
  const [busy, setBusy] = useState<{item:InboxItem; action:'accept'|'decline'|'cancel'} | null>(null);
  const submitting = useRef(false);
  const navBarScrollHandler = useNavBarScrollHandler();

  async function respond(item: InboxItem, action: 'accept'|'decline'|'cancel') {
    if (!isCurrent() || submitting.current) return;
    if (item.type === 'trip_invite' && !item.invitationRevision) {
      Alert.alert(tr('ui.refreshInvitations'), tr('ui.reopenInvitationBeforeResponding'));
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
      Alert.alert(action === 'cancel' ? tr('ui.cancellationNotConfirmed') : tr('ui.declineNotConfirmed'),
        errorCopy(res.message, tr('ui.refreshOrTryAgain')));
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
              { text: tr('common.notNow'), style: 'cancel' },
              { text: action.label, onPress: () => { if (isCurrent()) router.push(action.route as any); } },
            ]
          : undefined,
      );
      return;
    }
    Alert.alert(tr('common.error'), errorCopy(res.message, tr('ui.couldNotAcceptRequest')));
  }

  if (loading) {
    return (
      <View style={{ flex: 1 }}>
        {headerComponent}
        <View style={styles.center}>
          <ActivityIndicator size="large" color={color.signal} />
        </View>
      </View>
    );
  }

  if (failed) return <View>{headerComponent}</View>;
  if (items.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        {headerComponent}
        <EmptyState
          icon={Inbox}
          title={tr('ui.noPendingRequests')}
          description={tr('ui.friendRequestsCircleInvitesTripInvites')}
        />
      </View>
    );
  }

  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.id}
      contentContainerStyle={{ paddingBottom: space.xxxl }}
      onScroll={navBarScrollHandler}
      scrollEventThrottle={16}
      ListHeaderComponent={headerComponent ? <>{headerComponent}</> : undefined}
      ListFooterComponent={<NavBarFiller />}
      refreshControl={
        <RefreshControl refreshing={loading} onRefresh={onReload} tintColor={color.signal} />
      }
      renderItem={({ item }) => {
        const isBusy = busy?.item === item;
        const sent = item.type === 'trip_invite' && item.direction === 'outgoing';
        return (
          <View style={srStyles.card}>
            <View style={srStyles.headerRow}>
              <UserAvatarButton
                userId={item.actor?.id ?? ''}
                handle={item.actor?.handle}
                avatarUrl={item.actor?.avatarUrl}
                size={44}
                disabled={!item.actor?.id}
              />
              <View style={{ flex: 1 }}>
                <UserNameButton
                  userId={item.actor?.id ?? ''}
                  handle={item.actor?.handle}
                  displayName={item.actor?.name}
                  style={srStyles.name}
                  disabled={!item.actor?.id}
                />
                {secondaryIdentityText({ name: item.actor?.name, handle: item.actor?.handle }) ? (
                  <Text style={srStyles.handle}>{secondaryIdentityText({ name: item.actor?.name, handle: item.actor?.handle })}</Text>
                ) : null}
              </View>
              <View style={srStyles.typeChip}>
                <Text style={srStyles.typeChipText}>
                  {sent ? tr('ui.tripInviteSent') : REQUEST_TYPE_LABEL[item.type] ?? item.type}
                </Text>
              </View>
            </View>
            {item.targetName ? (
              <Text style={srStyles.targetName}>{item.targetName}</Text>
            ) : null}
            <View style={srStyles.actions}>
              {sent ? (
                <Pressable
                  accessibilityRole="button"
                  style={[srStyles.btnDecline, isBusy && { opacity: 0.55 }]}
                  onPress={() => respond(item,'cancel')}
                  disabled={busy !== null}
                >
                  {isBusy && <ActivityIndicator size="small" color={color.mute} />}
                  <Text style={[srStyles.btnDeclineText, { flexShrink: 1 }]}>{tr('ui.cancelInvitation')}</Text>
                </Pressable>
              ) : <>
              <Pressable
                accessibilityRole="button"
                style={[srStyles.btnAccept, isBusy && { opacity: 0.55 }]}
                onPress={() => respond(item,'accept')}
                disabled={busy !== null}
              >
                {isBusy && busy?.action === 'accept'
                  ? <ActivityIndicator size="small" color={color.onInk} style={{ marginEnd: 4 }} />
                  : <UserCheck size={14} color={color.onInk} />
                }
                <Text style={srStyles.btnAcceptText}>{tr('common.accept')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={[srStyles.btnDecline, isBusy && { opacity: 0.55 }]}
                onPress={() => respond(item,'decline')}
                disabled={busy !== null}
              >
                {isBusy && busy?.action === 'decline'
                  ? <ActivityIndicator size="small" color={color.mute} />
                  : <UserMinus size={14} color={color.mute} />}
                <Text style={srStyles.btnDeclineText}>{tr('common.decline')}</Text>
              </Pressable>
              </>}
            </View>
          </View>
        );
      }}
    />
  );
}

const srStyles = StyleSheet.create({
  card: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    padding: space.md,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    gap: space.sm,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  name: { ...t.bodyStrong, color: color.ink, fontWeight: '700' } as any,
  handle: { ...t.small, color: color.mute, fontSize: 12, marginTop: 1 } as any,
  typeChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: '#E0EFEC', maxWidth: '45%', // the name beside it keeps its place
  },
  typeChipText: { fontSize: 11, fontWeight: '600', color: color.deep },
  targetName: { ...t.small, color: color.mute, fontSize: 13 } as any,
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  btnAccept: {
    flex: 1,
    flexDirection: 'row', paddingHorizontal: space.xs,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    backgroundColor: color.ink,
  },
  btnAcceptText: { ...t.small, color: color.onInk, fontWeight: '700', fontSize: 13 } as any,
  btnDecline: {
    flex: 1,
    flexDirection: 'row', paddingHorizontal: space.xs,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    backgroundColor: color.haze,
  },
  btnDeclineText: { ...t.small, color: color.mute, fontWeight: '600', fontSize: 13 } as any,
});

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    backgroundColor: color.paperRaised,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  headerTitle: {
    ...t.heading,
    color: color.ink, flexShrink: 1,
  },
  markAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
    backgroundColor: '#EEF6FF',
  },
  markAllBtnText: {
    ...t.small,
    color: color.deep,
    fontWeight: '600',
  },
  tabBar: {
    backgroundColor: color.paperRaised,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
    flexGrow: 0,
  },
  tabBarContent: {
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    gap: space.xs,
  },
  tab: {
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    backgroundColor: 'transparent',
  },
  tabActive: {
    backgroundColor: color.ink,
  },
  tabText: {
    ...t.small,
    color: color.mute,
    fontWeight: '600',
  },
  tabTextActive: {
    color: color.onInk,
  },
  listContent: {
    paddingVertical: space.md,
  },
  // Wrapper that positions the dismiss button over the shared NotificationCard
  cardWrap: {
    position: 'relative',
  },
  dismissOverlay: {
    position: 'absolute',
    top: space.sm,
    end: space.sm,
    padding: space.xs,
    zIndex: 1,
  },
  entryPanel: {
    marginHorizontal: space.lg, marginBottom: space.md, padding: space.md, gap: space.sm,
    borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised,
  },
  entryHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  entryTitle: { ...t.small, fontWeight: '700', color: color.ink },
  entryRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  entryText: { ...t.small, color: color.mute },
  permActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
    backgroundColor: color.paperRaised,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.haze,
  },
  permBtn: {
    paddingHorizontal: 10, paddingVertical: 4,
    borderRadius: radius.pill, borderWidth: 1,
  },
  permBtnAccept: {
    backgroundColor: '#D97706', borderColor: '#D97706',
  },
  permBtnAcceptText: {
    ...t.stamp, color: '#fff', fontWeight: '700',
  },
  permBtnDecline: {
    backgroundColor: color.paper, borderColor: color.haze,
  },
  permBtnDeclineText: {
    ...t.stamp, color: color.mute, fontWeight: '700',
  },
  permDoneText: {
    ...t.stamp, color: color.success, fontWeight: '700',
    paddingHorizontal: space.lg, paddingBottom: space.sm,
    backgroundColor: color.paperRaised,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.haze,
  },
  sep: {
    height: space.sm,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: {
    padding: space.xl,
    alignItems: 'center',
  },
});
