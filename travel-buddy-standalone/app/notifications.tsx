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
import React, { useCallback, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, FlatList, ActivityIndicator,
  RefreshControl, ScrollView, Alert, Linking,
} from 'react-native';
import { UserAvatarButton } from '../src/components/interaction/UserAvatarButton';
import { UserNameButton } from '../src/components/interaction/UserNameButton';
import { secondaryIdentityText } from '../src/lib/displayIdentity';
import { router, useFocusEffect } from 'expo-router';
import { normalizeNotificationRoute } from '../src/lib/notificationRoute.ts';
import { FEED_FOCUS_TTL_MS } from '../src/hooks/usePosts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X, CheckCheck, UserCheck, UserMinus, Bell, Inbox } from 'lucide-react-native';
import { color, space, type as t, radius, shadow } from '../src/theme/tokens';
import { useNotifications } from '../src/hooks/useNotifications';
import { broadcastUnreadCounts } from '../src/hooks/useMessaging';
import { markNotificationsRead } from '../src/services/messaging';
import type { AppNotification, NotificationCategory } from '../src/services/notifications';
import { fetchOwnedApi } from '../src/services/ownedApiRequest.ts';
import { useRequests } from '../src/hooks/useRequests';
import { acceptRequest, declineRequest, cancelRequest } from '../src/services/requests'; import { ageRefusalPresentation } from '../src/lib/ageRefusal'; // one line: this file is cited by line
import type { InboxItem } from '../src/services/requests';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse';
import { NotificationCard } from '../src/components/cards/NotificationCard';
import { EmptyState } from '../src/components/ui/EmptyState';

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

function getPostIdFromActionUrl(actionUrl?: string | null): string | null {
  if (!actionUrl) return null;
  const match = actionUrl.match(/\/post\/([^/?]+)/);
  return match?.[1] ?? null;
}

async function respondToFeaturedPermission(
  postId: string,
  action: 'accept' | 'decline',
  isCurrent: () => boolean,
  disambiguator?: { featuredId?: string; category?: string },
): Promise<{ ok: boolean; message?: string }> {
  try {
    if (!/^[a-zA-Z0-9_-]+$/.test(postId)) return { ok: false };
    // Pass featuredId (preferred) or category in the body so the server can
    // disambiguate when the same post has multiple pending_permission rows.
    const body: Record<string, string> = {};
    if (disambiguator?.featuredId) body.featuredId = disambiguator.featuredId;
    else if (disambiguator?.category) body.category = disambiguator.category;
    const res = await fetchOwnedApi(
      `/api/admin/featured/${action === 'accept' ? 'accept-permission' : 'decline-permission'}/${postId}`,
      { method: 'POST', body, isCurrent },
    );
    if (res.ok && (await res.json())?.ok === true) return { ok: true };
  } catch { /* lost or invalid response */ }
  return { ok: false, message: 'Change not confirmed. Refresh and check the request.' };
}

const PRIORITY_BADGE: Record<string, { bg: string; text: string; label: string } | null> = {
  urgent:    { bg: '#FEE2E2', text: '#DC2626', label: 'Urgent' },
  important: { bg: '#FEF3C7', text: '#92400E', label: 'Important' },
  normal:    null,
  low:       null,
};

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(diff / 3600000);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(diff / 86400000);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

// ── Notification row: NotificationCard + dismiss overlay ─────────────────────

function ActivityCard({
  notification,
  onMarkRead,
  isCurrent,
  onDismiss,
}: {
  notification: AppNotification;
  isCurrent: (notification: AppNotification) => boolean;
  onMarkRead: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  const isFeaturedReq = isFeaturedPermissionRequest(notification);
  const [permBusy, setPermBusy] = useState<'accept' | 'decline' | null>(null);
  const [permDone, setPermDone] = useState<'accepted' | 'declined' | null>(null);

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
    if (!isCurrent(notification)) return;
    const postId = getPostIdFromActionUrl(notification.actionUrl);
    if (!postId) { Alert.alert('Error', 'Could not find post ID for this request.'); return; }
    const meta = (notification as any).metadata as Record<string, unknown> | undefined;
    const disambiguator = {
      featuredId: (meta?.featuredId as string | undefined) || undefined,
      category:   (meta?.category   as string | undefined) || undefined,
    };
    setPermBusy(action);
    const result = await respondToFeaturedPermission(postId, action, () => isCurrent(notification), disambiguator);
    setPermBusy(null);
    if (!isCurrent(notification)) return;
    if (result.ok) {
      setPermDone(action === 'accept' ? 'accepted' : 'declined');
      onMarkRead(notification.id);
    } else {
      Alert.alert(
        action === 'accept' ? 'Could not accept' : 'Could not decline',
        result.message ?? 'Please try again.',
      );
    }
  }, [notification, onMarkRead, isCurrent]);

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
      {isFeaturedReq && !permDone && (
        <View style={styles.permActionsRow}>
          <Pressable
            style={[styles.permBtn, styles.permBtnDecline]}
            onPress={() => handleFeaturedPermission('decline')}
            disabled={permBusy !== null}
            hitSlop={4}
          >
            <Text style={styles.permBtnDeclineText}>{permBusy === 'decline' ? '…' : 'Decline'}</Text>
          </Pressable>
          <Pressable
            style={[styles.permBtn, styles.permBtnAccept]}
            onPress={() => handleFeaturedPermission('accept')}
            disabled={permBusy !== null}
            hitSlop={4}
          >
            <Text style={styles.permBtnAcceptText}>{permBusy === 'accept' ? '…' : 'Accept'}</Text>
          </Pressable>
        </View>
      )}
      {isFeaturedReq && permDone && (
        <Text style={styles.permDoneText}>
          {permDone === 'accepted' ? '✓ Accepted' : 'Declined'}
        </Text>
      )}
      {/* Dismiss button */}
      <Pressable
        style={styles.dismissOverlay}
        onPress={() => { if (isCurrent(notification)) onDismiss(notification.id); }}
        hitSlop={8}
      >
        <X size={14} color={color.faint} />
      </Pressable>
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
        <Text style={styles.headerTitle}>Activity Center</Text>
        <View style={{ flex: 1 }} />
        {!!pending && <ActivityIndicator accessibilityLabel="Updating notifications" />}
        {activeTab !== 'requests' && unreadCount > 0 && (
          <Pressable
            disabled={!!pending}
            style={styles.markAllBtn}
            onPress={() => markAllRead(activeTabDef.category)}
            hitSlop={8}
          >
            <CheckCheck size={16} color={color.deep} />
            <Text style={styles.markAllBtnText}>Mark all read</Text>
          </Pressable>
        )}
        <Pressable onPress={() => router.back()} hitSlop={8} style={{ marginLeft: space.md }}>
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
      {!!problem && (
        <View style={styles.header}>
          <Text accessibilityRole="alert" style={{flex: 1}}>{problem}</Text>
          <Pressable accessibilityRole="button" hitSlop={8} onPress={activeTab === 'requests' ? reloadRequests : reload}>
            <Text style={styles.markAllBtnText}>Retry</Text>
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
                    <Text style={styles.markAllBtnText}>Retry loading more</Text>
                  </Pressable>
                </View>
              )}
              <NavBarFiller />
            </>
          }
          ListEmptyComponent={error ? null :
            <EmptyState
              icon={Bell}
              title="All caught up"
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
        res.message ?? 'Refresh or try again.');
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
    Alert.alert('Error', res.message ?? 'Could not accept request.');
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
          title="No pending requests"
          description="Friend requests, circle invites, and trip invites will appear here."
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
                  {sent ? 'Trip invite sent' : REQUEST_TYPE_LABEL[item.type] ?? item.type}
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
                  <Text style={srStyles.btnDeclineText}>Cancel invitation</Text>
                </Pressable>
              ) : <>
              <Pressable
                accessibilityRole="button"
                style={[srStyles.btnAccept, isBusy && { opacity: 0.55 }]}
                onPress={() => respond(item,'accept')}
                disabled={busy !== null}
              >
                {isBusy && busy?.action === 'accept'
                  ? <ActivityIndicator size="small" color={color.onInk} style={{ marginRight: 4 }} />
                  : <UserCheck size={14} color={color.onInk} />
                }
                <Text style={srStyles.btnAcceptText}>Accept</Text>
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
                <Text style={srStyles.btnDeclineText}>Decline</Text>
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
    backgroundColor: '#E0EFEC',
  },
  typeChipText: { fontSize: 11, fontWeight: '600', color: color.deep },
  targetName: { ...t.small, color: color.mute, fontSize: 13 } as any,
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  btnAccept: {
    flex: 1,
    flexDirection: 'row',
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
    flexDirection: 'row',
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
    color: color.ink,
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
    right: space.sm,
    padding: space.xs,
    zIndex: 1,
  },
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
