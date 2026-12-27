/**
 * Hashtag Feed — /hashtag/:slug
 *
 * Shows all content tagged with a given hashtag across tabs:
 *   Top | Recent | Events | People | Places | Circles | Trips
 *
 * Scope filter: Global | Current City | Nearby
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  View, Text, Pressable, FlatList, StyleSheet, ActivityIndicator, ScrollView, Alert,
} from 'react-native';
import { Avatar } from '../../src/components/ui/Avatar';
import { CachedImage } from '../../src/components/CachedImage'; import { MemoryCover } from '../../src/components/ui/MemoryCover.tsx';
import { useLocalSearchParams, router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft, Hash, MapPin, Calendar, Users, Plane, Flag,
} from 'lucide-react-native';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { SaveButton } from '../../src/components/SaveButton';
import { color, space, radius, type as t, shadow, avatar } from '../../src/theme/tokens';
import {
  getHashtag, getHashtagFeed, followHashtag, unfollowHashtag, reportHashtag, savedHashtagTarget,
  type HashtagMeta, type FeedItem, type FeedTab, type FeedScope,
  type FeedPostItem, type FeedUserItem, type FeedEventItem,
  type FeedPlaceItem, type FeedCircleItem, type FeedTripItem,
  type HashtagReportReason,
} from '../../src/services/hashtag';
import { RichText } from '../../src/components/RichText';
import { useLocationContext } from '../../src/context/LocationContext';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse'; import { errorCopy } from '../../src/lib/errorCopy'; import { eventDay } from '../../src/lib/eventDateTime'; import { handleUnderName, primaryIdentityText } from '../../src/lib/displayIdentity.ts';

// ── Tab config ─────────────────────────────────────────────────────────────────

const TABS: { key: FeedTab; label: string }[] = [
  { key: 'top',     label: 'Top' },
  { key: 'recent',  label: 'Recent' },
  { key: 'events',  label: 'Events' },
  { key: 'people',  label: 'People' },
  { key: 'places',  label: 'Places' },
  { key: 'circles', label: 'Circles' },
  { key: 'trips',   label: 'Trips' },
];

const SCOPES: { key: FeedScope; label: string }[] = [
  { key: 'global',  label: 'Global' },
  { key: 'city',    label: 'Current City' },
  { key: 'nearby',  label: 'Nearby' },
];

// ── Helpers ────────────────────────────────────────────────────────────────────

function timeAgo(iso: string): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

// ── Feed item renderers ────────────────────────────────────────────────────────

function PostRow({ item, position }: { item: FeedPostItem; position: number }) {
  'use no memo'; const openPost = () => router.push(`/post/${item.id}` as any);
  const authorName = item.author ? primaryIdentityText(item.author, '') : null;
  return (
    // Touching anywhere on the row opens the post, but the row is not one
    // accessibility stop: the author, the inline links and the stats line
    // (Open post) are reached on their own.
    <Pressable
      style={fr.row}
      onPress={openPost}
      accessible={false}
    >
      {item.mediaUrls.length > 0 && (
        <MemoryCover uri={item.mediaUrls[0]} style={fr.postThumb} small><CachedImage source={{ uri: item.mediaUrls[0] }} style={fr.postThumb} fallbackLabel="" /></MemoryCover>
      )}
      <View style={fr.postBody}>
        {item.author && (
          <Pressable
            style={fr.authorRow}
            onPress={() => router.push(`/u/${item.author!.handle}` as any)}
            accessibilityRole="button"
            accessibilityLabel={`View author ${authorName}`}
          >
            <Avatar
              uri={item.author.avatarUrl}
              name={authorName}
              size={24}
            />
            <Text style={fr.authorName}>{authorName}</Text>
            <Text style={fr.meta}>{timeAgo(item.createdAt)}</Text>
          </Pressable>
        )}
        <RichText content={item.content} tags={item.tags} hashtagUsages={item.hashtagUsages} style={fr.postContent} numberOfLines={3} />
        {/* Labelled by position and visible author only. The post text stays out
            because it can hold blocked or deleted mentions. */}
        <Pressable
          style={fr.statRow}
          onPress={openPost}
          accessibilityRole="button"
          accessibilityLabel={`Open post ${position}${authorName ? ` by ${authorName}` : ''}`}
          accessibilityValue={{ text: [
            item.author ? timeAgo(item.createdAt) : null,
            `${item.likeCount} ${item.likeCount === 1 ? 'like' : 'likes'}`,
            `${item.commentCount} ${item.commentCount === 1 ? 'comment' : 'comments'}`,
          ].filter(Boolean).join(', ') }}
        >
          <Text style={fr.stat}>♡ {item.likeCount}</Text>
          <Text style={fr.stat}>💬 {item.commentCount}</Text>
        </Pressable>
      </View>
    </Pressable>
  );
}

function UserRow({ item }: { item: FeedUserItem }) {
  return (
    <Pressable accessibilityRole="button"
      style={fr.row}
      onPress={() => router.push(`/u/${item.handle}` as any)}
    >
      <Avatar uri={item.avatarUrl} name={primaryIdentityText(item)} size={44} />
      <View style={fr.rowInfo}>
        <Text style={fr.rowTitle}>{primaryIdentityText(item)}</Text>
        {handleUnderName(item) ? <Text style={fr.rowSub}>{handleUnderName(item)}</Text> : null}
      </View>
    </Pressable>
  );
}

function EventRow({ item }: { item: FeedEventItem }) {
  const dateStr = eventDay(item.startAt, item.timezone, { month: 'short', day: 'numeric' }) || null;
  return (
    <Pressable style={fr.row} accessibilityRole="button" onPress={() => router.push(`/event/${item.id}` as any)}>
      <View style={[fr.typeIcon, { backgroundColor: '#8B5CF6' + '18' }]}>
        <Calendar size={18} color="#8B5CF6" />
      </View>
      <View style={fr.rowInfo}>
        <Text style={fr.rowTitle} numberOfLines={1}>{item.name}</Text>
        {(item.location || dateStr) && (
          <Text style={fr.rowSub} numberOfLines={1}>
            {[dateStr, item.location].filter(Boolean).join(' · ')}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

function PlaceRow({ item }: { item: FeedPlaceItem }) {
  return (
    // The id is Discovery's own, as in a mention of a place: see mentionNavigationRoute.
    <Pressable style={fr.row} accessibilityRole="button" onPress={() => router.push(`/place/${item.id}?mention=1` as any)}>
      {item.imageUrl ? (
        <CachedImage source={{ uri: item.imageUrl }} style={fr.placeThumb} fallbackLabel="" />
      ) : (
        <View style={[fr.typeIcon, { backgroundColor: color.success + '18' }]}>
          <MapPin size={18} color={color.success} />
        </View>
      )}
      <View style={fr.rowInfo}>
        <Text style={fr.rowTitle} numberOfLines={1}>{item.name}</Text>
        {(item.city || item.placeType) && (
          <Text style={fr.rowSub} numberOfLines={1}>
            {[item.city, item.placeType].filter(Boolean).join(' · ')}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

function CircleRow({ item }: { item: FeedCircleItem }) {
  return (
    <View style={fr.row}>
      <View style={[fr.typeIcon, { backgroundColor: color.warn + '18' }]}>
        <Users size={18} color={color.warn} />
      </View>
      <View style={fr.rowInfo}>
        <Text style={fr.rowTitle} numberOfLines={1}>{item.name}</Text>
        <Text style={fr.rowSub}>Circle</Text>
      </View>
    </View>
  );
}

function TripRow({ item }: { item: FeedTripItem }) {
  return (
    <Pressable accessibilityRole="button"
      style={fr.row}
      onPress={() => router.push(`/trip/${item.id}` as any)}
    >
      <View style={[fr.typeIcon, { backgroundColor: color.deep + '18' }]}>
        <Plane size={18} color={color.deep} />
      </View>
      <View style={fr.rowInfo}>
        <Text style={fr.rowTitle} numberOfLines={1}>{item.name}</Text>
        {item.destination && (
          <Text style={fr.rowSub} numberOfLines={1}>{item.destination}</Text>
        )}
      </View>
    </Pressable>
  );
}

function FeedRow({ item, position }: { item: FeedItem; position: number }) {
  if (item.type === 'post')    return <PostRow   item={item as FeedPostItem} position={position} />;
  if (item.type === 'user')    return <UserRow   item={item as FeedUserItem} />;
  if (item.type === 'event')   return <EventRow  item={item as FeedEventItem} />;
  if (item.type === 'place')   return <PlaceRow  item={item as FeedPlaceItem} />;
  if (item.type === 'circle')  return <CircleRow item={item as FeedCircleItem} />;
  if (item.type === 'trip')    return <TripRow   item={item as FeedTripItem} />;
  return null;
}

// ── Main screen ────────────────────────────────────────────────────────────────

export default function HashtagFeedScreen() {
  const { slug, savedHashtagId } = useLocalSearchParams<{ slug: string; savedHashtagId?: string }>();
  const viewer = usePrivateSurfaceKey();
  return <HashtagForViewer key={JSON.stringify([viewer, slug, savedHashtagId])} slug={slug} savedId={savedHashtagId} />;
}

function HashtagForViewer({ slug, savedId }: { slug: string; savedId?: string }) {
  const target = React.useMemo(() => savedId === undefined
    ? (typeof slug === 'string' && slug ? slug : null)
    : savedHashtagTarget(slug, savedId), [slug, savedId]);
  const visit = useRef(0);
  const feedGeneration = useRef(0);
  const pagePending = useRef(false);
  const followPending = useRef(false);
  const insets = useSafeAreaInsets();
  const { locationState } = useLocationContext();
  const navBarScrollHandler = useNavBarScrollHandler();

  const [meta, setMeta] = useState<HashtagMeta | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [temporaryFailure, setTemporaryFailure] = useState(false);
  const metaPending = useRef(false);
  const [following, setFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const reportPending = useRef(false); // two open dialogs must not send two reports

  const [activeTab, setActiveTab] = useState<FeedTab>('recent');
  const [scope, setScope] = useState<FeedScope>('global');

  const [items, setItems] = useState<FeedItem[]>([]);
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadMetadata = useCallback(() => {
    if (metaPending.current) return;
    metaPending.current = !!target;
    const current = ++visit.current;
    setMetaLoading(!!target);
    setUnavailable(!target);
    setTemporaryFailure(false);
    if (target) void getHashtag(target).then((res) => {
      if (current !== visit.current) return;
      metaPending.current = false;
      setMetaLoading(false);
      if (res.ok && res.data && (typeof target === 'string' ||
          (res.data.id === target.id && res.data.slug === target.slug))) {
        setMeta(res.data);
        setFollowing(res.data.isFollowing);
      } else if (!res.ok && res.status && (res.status === 429 || res.status >= 500)) {
        setTemporaryFailure(true);
      } else {
        setUnavailable(true);
      }
    });
  }, [target]);

  usePrivateFocusEffect(useCallback(() => {
    loadMetadata();
    return () => {
      ++visit.current;
      metaPending.current = false;
      ++feedGeneration.current;
      followPending.current = reportPending.current = false;
      setFollowBusy(false);
      setReportBusy(false);
      setMeta(null);
      setItems([]);
      setMetaLoading(true);
    };
  }, [loadMetadata]));

  const loadFeed = useCallback(
    async (tab: FeedTab, sc: FeedScope, before?: string | null) => {
      if (!target || (before && pagePending.current)) return;
      const generation = before ? feedGeneration.current : ++feedGeneration.current;
      pagePending.current = !!before;
      if (before) {
        setLoadingMore(true);
      } else {
        setFeedLoading(true);
        setLoadingMore(false);
        setHasMore(false);
        setFeedError(null);
      }
      // Pass city for scoped requests — locationState.place.city comes from GPS or manual selection.
      const city = (sc === 'city' || sc === 'nearby') ? (locationState.place.city ?? null) : null;
      if (sc !== 'global' && !city?.trim()) {
        pagePending.current = false;
        setFeedLoading(false);
        setLoadingMore(false);
        setFeedError('Choose a city or switch to Global.');
        return;
      }
      const res = await getHashtagFeed(target, tab, sc, city, before ?? null);
      if (generation !== feedGeneration.current) return;
      pagePending.current = false;
      if (res.status === 404) {
        setUnavailable(true);
        setItems([]);
        setMeta(null);
        return;
      }
      if (before) {
        setLoadingMore(false);
      } else {
        setFeedLoading(false);
      }
      if (res.ok && res.data && res.data.tab === tab && res.data.scope === sc) {
        const rows = res.data.items;
        setItems(prev => {
          const merged = new Map<string, FeedItem>();
          for (const item of before ? [...prev, ...rows] : rows) merged.set(`${item.type}:${item.id}`, item);
          return [...merged.values()];
        });
        setHasMore(res.data.hasMore && !!res.data.nextCursor && res.data.nextCursor !== before);
        // Use the backend-provided cursor (oldest usage row's created_at).
        // This works across all tabs — post/people/places/circles/trips/events —
        // because the cursor comes from hashtag_usage.created_at, not the entity.
        setCursor(res.data.nextCursor ?? null);
      } else {
        setFeedError(errorCopy(res.error, 'Failed to load feed'));
      }
    },
    [target, locationState.place.city],
  );

  useEffect(() => {
    if (!meta) return;
    setItems([]);
    setCursor(null);
    loadFeed(activeTab, scope);
  }, [meta, activeTab, scope, loadFeed]);

  async function handleReport() {
    if (reportBusy || !target) return;
    const current = visit.current;
    Alert.alert(
      `Report #${slug}`,
      'Why are you reporting this hashtag?',
      [
        { text: 'Spam', onPress: () => submitReport('spam', current) },
        { text: 'Misleading', onPress: () => submitReport('misleading', current) },
        { text: 'Abusive content', onPress: () => submitReport('abusive', current) },
        { text: 'Cancel', style: 'cancel' },
      ],
    );
  }

  async function submitReport(reason: HashtagReportReason, current: number) {
    if (!target || current !== visit.current || reportPending.current) return;
    reportPending.current = true;
    setReportBusy(true);
    const res = await reportHashtag(target, reason);
    if (current !== visit.current) return;
    reportPending.current = false;
    setReportBusy(false);
    if (res.ok) {
      Alert.alert('Reported', 'Thank you — your report has been submitted.');
    } else {
      Alert.alert('Failed', errorCopy(res.error, 'Could not submit report. Please try again.'));
    }
  }

  async function handleFollow() {
    if (!target || followPending.current) return;
    const current = visit.current;
    followPending.current = true;
    setFollowBusy(true);
    const res = following ? await unfollowHashtag(target) : await followHashtag(target);
    if (current !== visit.current) return;
    followPending.current = false;
    if (res.ok && res.data?.ok) setFollowing(res.data.following);
    else Alert.alert('Could not update follow', errorCopy(res.error, 'Please try again.'));
    setFollowBusy(false);
  }

  if (metaLoading) {
    return (
      <View style={[s.container, { paddingTop: insets.top }]}>
        <View style={s.topBar}>
          <Pressable onPress={() => returnToPreviousScreen('/(tabs)/discovery')} hitSlop={11} accessibilityRole="button" accessibilityLabel="Back">
            <ArrowLeft size={22} color={color.ink} />
          </Pressable>
        </View>
        <View style={s.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      </View>
    );
  }

  if (unavailable || !meta) {
    return (
      <View style={[s.container, { paddingTop: insets.top }]}>
        <View style={s.topBar}>
          <Pressable onPress={() => returnToPreviousScreen('/(tabs)/discovery')} hitSlop={11} accessibilityRole="button" accessibilityLabel="Back">
            <ArrowLeft size={22} color={color.ink} />
          </Pressable>
        </View>
        <View style={s.center}>
          <View style={s.unavailWrap}>
            <Hash size={32} color={color.haze} />
            <Text style={s.unavailTitle}>
              {temporaryFailure ? 'Could not load this hashtag' : 'This hashtag is unavailable'}
            </Text>
            {temporaryFailure ? (
              <Pressable style={s.retryBtn} accessibilityRole="button" onPress={loadMetadata}>
                <Text style={s.retryText}>Try again</Text>
              </Pressable>
            ) : (
              <Text style={s.unavailSub}>It may have been removed or blocked.</Text>
            )}
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={[s.container, { paddingTop: insets.top }]}>
      {/* Top bar */}
      <View style={s.topBar}>
        <Pressable onPress={() => returnToPreviousScreen('/(tabs)/discovery')} hitSlop={11} accessibilityRole="button" accessibilityLabel="Back">
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <View style={s.topBarCenter}>
          <Text style={s.topTitle}>#{meta.slug}</Text>
          <Text style={s.topSub}>
            {meta.usageCount.toLocaleString()} {meta.usageCount === 1 ? 'post' : 'posts'}
          </Text>
        </View>
        <Pressable
          style={[s.followBtn, following && s.followBtnActive]}
          onPress={() => { void handleFollow(); }}
          accessibilityRole="button"
          accessibilityLabel={following ? 'Following' : 'Follow'}
          accessibilityState={{ selected: following, busy: followBusy, disabled: followBusy }}
          disabled={followBusy}
        >
          {followBusy
            ? <ActivityIndicator size="small" color={following ? color.deep : color.onInk} />
            : <Text style={[s.followBtnText, following && s.followBtnTextActive]}>
                {following ? 'Following' : 'Follow'}
              </Text>
          }
        </Pressable>
        {meta && <SaveButton entityType="hashtag" entityId={meta.id} size={18} />}
        <Pressable
          onPress={handleReport} hitSlop={10} disabled={reportBusy} style={s.reportBtn}
          accessibilityRole="button" accessibilityLabel="Report hashtag"
          accessibilityState={{ disabled: reportBusy, busy: reportBusy }}
        >
          <Flag size={18} color={color.haze} />
        </Pressable>
      </View>

      {/* Scope pills */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={s.scopeRow}
        style={s.scopeScroll}
      >
        {SCOPES.map(({ key, label }) => (
          <Pressable
            key={key}
            style={[s.scopePill, scope === key && s.scopePillActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: scope === key }}
            onPress={() => setScope(key)}
          >
            <Text style={[s.scopePillText, scope === key && s.scopePillTextActive]}>
              {label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      {/* Tab bar */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={s.tabRow}
        style={s.tabScroll}
      >
        {TABS.map(({ key, label }) => (
          <Pressable
            key={key}
            style={[s.tab, activeTab === key && s.tabActive]}
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === key }}
            onPress={() => setActiveTab(key)}
          >
            <Text style={[s.tabText, activeTab === key && s.tabTextActive]}>{label}</Text>
          </Pressable>
        ))}
      </ScrollView>

      {/* Feed */}
      {feedLoading ? (
        <View style={s.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      ) : feedError ? (
        <View style={s.center}>
          <Text style={s.errorText}>{feedError}</Text>
          <Pressable style={s.retryBtn} accessibilityRole="button" onPress={() => loadFeed(activeTab, scope)}>
            <Text style={s.retryText}>Try again</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => `${item.type}-${item.id}`}
          renderItem={({ item, index }) => <FeedRow item={item} position={index + 1} />}
          contentContainerStyle={s.list}
          showsVerticalScrollIndicator={false}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ItemSeparatorComponent={() => <View style={s.divider} />}
          onEndReached={() => {
            if (hasMore && !loadingMore && cursor) {
              loadFeed(activeTab, scope, cursor);
            }
          }}
          onEndReachedThreshold={0.4}
          ListFooterComponent={
            <>
              {loadingMore ? (
                <View style={s.footerLoader}>
                  <ActivityIndicator size="small" color={color.signal} />
                </View>
              ) : null}
              <NavBarFiller />
            </>
          }
          ListEmptyComponent={
            <View style={s.emptyWrap}>
              <Hash size={28} color={color.haze} />
              <Text style={s.emptyTitle}>No {activeTab} content yet</Text>
              <Text style={s.emptySub}>
                Be the first to use #{meta.slug} in a post.
              </Text>
            </View>
          }
        />
      )}
    </View>
  );
}

// ── Feed row styles ─────────────────────────────────────────────────────────────

const fr = StyleSheet.create({
  row: {
    flexDirection: 'row', gap: space.md,
    paddingHorizontal: space.lg, paddingVertical: space.md,
    alignItems: 'flex-start',
  },
  postThumb: { width: 60, height: 60, borderRadius: radius.sm, backgroundColor: color.haze },
  postBody: { flex: 1, gap: 4 },
  authorRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  authorName: { ...t.small, color: color.ink, fontWeight: '600' },
  meta: { ...t.small, color: color.faint },
  postContent: { ...t.body, color: color.ink, lineHeight: 20 },
  statRow: { flexDirection: 'row', gap: space.md, marginTop: 2 },
  stat: { ...t.small, color: color.mute },

  avatarLgInitial: { fontSize: 16, fontWeight: '700', color: color.onInk },

  rowInfo: { flex: 1, gap: 3, justifyContent: 'center' },
  rowTitle: { ...t.bodyStrong, color: color.ink },
  rowSub: { ...t.small, color: color.mute },

  typeIcon: {
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  placeThumb: { width: 44, height: 44, borderRadius: radius.sm, backgroundColor: color.haze },
});

// ── Screen styles ──────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: color.paper },

  topBar: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.md,
  },
  topBarCenter: { flex: 1, alignItems: 'center', gap: 2 },
  topTitle: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  topSub: { ...t.small, color: color.mute },

  followBtn: {
    paddingHorizontal: space.md, paddingVertical: 7,
    borderRadius: radius.pill, backgroundColor: color.deep,
  },
  followBtnActive: {
    backgroundColor: 'transparent', borderWidth: 1.5, borderColor: color.deep,
  },
  followBtnText: { ...t.small, color: color.onInk, fontWeight: '700', fontSize: 12 },
  followBtnTextActive: { color: color.deep },
  reportBtn: { padding: 4 },

  scopeScroll: { flexGrow: 0, flexShrink: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.haze },
  scopeRow: { paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.sm },
  scopePill: {
    paddingHorizontal: space.md, paddingVertical: 5,
    borderRadius: radius.pill, borderWidth: 1.5, borderColor: color.haze,
  },
  scopePillActive: { borderColor: color.signal, backgroundColor: color.signal + '12' },
  scopePillText: { ...t.small, color: color.mute, fontWeight: '600' },
  scopePillTextActive: { color: color.signal },

  tabScroll: { flexGrow: 0, flexShrink: 0, borderBottomWidth: 1.5, borderBottomColor: color.haze },
  tabRow: { paddingHorizontal: space.lg, gap: 0 },
  tab: { paddingHorizontal: space.md, paddingVertical: space.md },
  tabActive: { borderBottomWidth: 2, borderBottomColor: color.ink },
  tabText: { ...t.small, color: color.mute, fontWeight: '600' },
  tabTextActive: { color: color.ink },

  list: { flexGrow: 1, paddingBottom: 40 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.haze, marginLeft: space.lg },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  errorText: { ...t.body, color: color.mute, textAlign: 'center', marginBottom: space.md },
  retryBtn: {
    paddingHorizontal: space.lg, paddingVertical: space.sm,
    borderRadius: radius.pill, borderWidth: 1.5, borderColor: color.haze,
  },
  retryText: { ...t.small, color: color.ink, fontWeight: '700' },

  emptyWrap: {
    paddingTop: 60, alignItems: 'center', gap: space.md,
    paddingHorizontal: space.xl,
  },
  emptyTitle: { ...t.bodyStrong, color: color.ink, textAlign: 'center' },
  emptySub: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 22 },

  unavailWrap: { alignItems: 'center', gap: space.md },
  unavailTitle: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  unavailSub: { ...t.small, color: color.mute, textAlign: 'center' },

  footerLoader: { paddingVertical: space.xl, alignItems: 'center' },
});
