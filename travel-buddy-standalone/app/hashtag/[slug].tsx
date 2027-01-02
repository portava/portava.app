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
  View, Text, Pressable, FlatList, StyleSheet, ActivityIndicator, ScrollView, Alert, useWindowDimensions,
} from 'react-native';
import { Avatar } from '../../src/components/ui/Avatar';
import { CachedImage } from '../../src/components/CachedImage'; import { MemoryCover } from '../../src/components/ui/MemoryCover.tsx';
import { useLocalSearchParams, router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft, Hash, Heart, MapPin, MessageCircle, Users, Flag,
} from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { SaveButton } from '../../src/components/SaveButton';
import { avatar } from '../../src/theme/tokens';
import { brand, corner, displayText, fitDisplay, voice, displayWidth } from '../../src/theme/brand.ts';
import { cityPhotoUri, type SceneName } from '../../src/lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../../src/components/ui/CityPhoto.tsx';
import { EmptyState } from '../../src/components/ui/EmptyState';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox';
import { TicketShape, TicketTear } from '../../src/components/ui/Ticket.tsx';
import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx';
import { useHeroClock } from '../../src/components/trips/PageHero.tsx';
import { PersonRow, RoundAction } from '../../src/components/profile/PersonRow.tsx';
import { ProfileClosedPage } from '../../src/components/profile/ProfileClosedPage.tsx';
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
import { webState } from '../../src/lib/spokenOnWeb.ts';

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
      style={fr.post}
      onPress={openPost}
      accessible={false}
    >
      {item.mediaUrls.length > 0 && (
        <MemoryCover uri={item.mediaUrls[0]} style={fr.postPhoto}><CachedImage source={{ uri: item.mediaUrls[0] }} thumbnailWidth={900} style={fr.postPhoto} fallbackLabel="" /></MemoryCover>
      )}
      <View style={fr.postBody} pointerEvents="box-none">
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
              size={avatar.s40}
              style={fr.face}
            />
            <Text style={fr.authorName} numberOfLines={1}>{authorName}</Text>
            <Text style={fr.meta}>{timeAgo(item.createdAt)}</Text>
          </Pressable>
        )}
        <RichText content={item.content} tags={item.tags} hashtagUsages={item.hashtagUsages} style={item.mediaUrls[0] ? fr.postContent : fr.postWords} numberOfLines={4} />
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
          <Heart size={20} strokeWidth={2.2} color={brand.ink} />
          <Text style={fr.stat}>{item.likeCount}</Text>
          <MessageCircle size={20} strokeWidth={2.2} color={brand.ink} style={fr.secondStat} />
          <Text style={fr.stat}>{item.commentCount}</Text>
        </Pressable>
      </View>
    </Pressable>
  );
}

function UserRow({ item }: { item: FeedUserItem }) {
  return (
    <View style={fr.edge}>
      <PersonRow
        avatarUrl={item.avatarUrl}
        initialsOf={primaryIdentityText(item)}
        name={primaryIdentityText(item)}
        handle={handleUnderName(item)}
        onPress={() => router.push(`/u/${item.handle}` as any)}
      />
    </View>
  );
}

/** An event is a ticket: its day on the stub, in the time zone of the event. */
function EventRow({ item }: { item: FeedEventItem }) {
  const dateStr = eventDay(item.startAt, item.timezone, { month: 'short', day: 'numeric' }) || null;
  const day = eventDay(item.startAt, item.timezone, { day: 'numeric' });
  const month = eventDay(item.startAt, item.timezone, { month: 'short' });
  return (
    <Pressable style={({ pressed }) => [fr.event, pressed && s.pressed]} accessibilityRole="button" onPress={() => router.push(`/event/${item.id}` as any)}>
      {dateStr ? (
        <>
          <View style={fr.stub} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Text style={fr.stubDay} maxFontSizeMultiplier={1.25}>{day}</Text>
            <Text style={fr.stubMonth} maxFontSizeMultiplier={1.25}>{month}</Text>
          </View>
          <TicketTear vertical size={20} ground={brand.paper} line={brand.onInk} />
        </>
      ) : null}
      <View style={fr.eventWords}>
        <Text style={fr.eventTitle} numberOfLines={2}>{item.name}</Text>
        {(item.location || dateStr) && (
          <Text style={fr.eventMeta} numberOfLines={2}>
            {[dateStr, item.location].filter(Boolean).join(' · ')}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

/** Something with no picture of its own: its sign on the ticket of the logo. */
function Sign({ Icon }: { Icon: LucideIcon }) {
  return (
    <View style={fr.sign}>
      <View style={StyleSheet.absoluteFill}><TicketShape width={64} height={46} /></View>
      <View><Icon size={23} strokeWidth={2.2} color={brand.ink} /></View>
    </View>
  );
}

function PlaceRow({ item }: { item: FeedPlaceItem }) {
  const facts = [item.city, item.placeType].filter(Boolean).join(' · ');
  return (
    // The id is Discovery's own, as in a mention of a place: see mentionNavigationRoute.
    <Pressable style={({ pressed }) => [fr.row, pressed && s.pressed]} accessibilityRole="button" onPress={() => router.push(`/place/${item.id}?mention=1` as any)}>
      {item.imageUrl ? (
        <CachedImage source={{ uri: item.imageUrl }} thumbnailWidth={300} style={fr.placePhoto} fallbackLabel="" />
      ) : <Sign Icon={MapPin} />}
      <View style={fr.rowInfo}>
        <Text style={fr.rowTitle} numberOfLines={2}>{item.name}</Text>
        {facts ? <Text style={fr.rowSub} numberOfLines={2}>{facts}</Text> : null}
      </View>
    </Pressable>
  );
}

function CircleRow({ item }: { item: FeedCircleItem }) {
  return (
    <View style={fr.row}>
      <Sign Icon={Users} />
      <View style={fr.rowInfo}>
        <Text style={fr.rowTitle} numberOfLines={2}>{item.name}</Text>
        <Text style={fr.rowSub}>Circle</Text>
      </View>
    </View>
  );
}

function TripRow({ item }: { item: FeedTripItem }) {
  return (
    <Pressable accessibilityRole="button"
      style={({ pressed }) => [fr.trip, pressed && s.pressed]}
      onPress={() => router.push(`/trip/${item.id}` as any)}
    >
      <CityPhoto city={item.destination?.split(',')[0] ?? null} width={760} height={420} style={StyleSheet.absoluteFill} />
      <Text style={fr.tripTitle} numberOfLines={2}>{item.name}</Text>
      {item.destination && (
        <Text style={fr.tripMeta} numberOfLines={1}>{item.destination}</Text>
      )}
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
  const { width: windowWidth, height, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const { onScroll, onHeroLayout, past } = useHeroClock(navBarScrollHandler, insets.top + BAR);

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
      Alert.alert('Reported', 'Thank you. Your report has been submitted.');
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

  const leave = () => returnToPreviousScreen('/(tabs)/discovery');

  if (metaLoading) {
    return (
      <View style={s.container}>
        <FrontStatusBar style="light" />
        <View style={[s.bar, { paddingTop: insets.top + 6 }]}>
          <RoundBack onPress={leave} />
        </View>
        <CityPhoto scene={SCENE} shade="hero" width={1000} height={1100} style={[s.hero, { minHeight: heroHeight(height), paddingTop: insets.top + BAR }]}>
          <View style={s.heroWords}><ActivityIndicator accessible color={brand.paper} accessibilityLabel="Loading hashtag" /></View>
        </CityPhoto>
        <FeedSkeleton />
      </View>
    );
  }

  if (unavailable || !meta) {
    return (
      <ProfileClosedPage bar="" onBack={leave} scene={SCENE} hang={false}
        title={temporaryFailure ? 'Could not load this hashtag' : 'This hashtag is unavailable'}
        body={temporaryFailure ? undefined : 'It may have been removed or blocked.'}
        action={temporaryFailure ? { label: 'Try again', onPress: loadMetadata } : undefined} />
    );
  }

  const tag = `#${meta.slug}`;
  const size = Math.round(Math.min(fitDisplay([tag], width - 56, 82, 26) / Math.max(1, Math.min(fontScale, 1.35)), Math.max(26, (width - 56) / displayWidth(tag)) / Math.max(1, fontScale))); // with larger text the word that hangs stays on its line
  const picture = cityPhotoUri(meta.topCity) ? { city: meta.topCity } : { scene: SCENE };
  const top = (
    <View>
      <CityPhoto {...picture} shade="hero" width={1000} height={1100} style={[s.hero, { minHeight: heroHeight(height), paddingTop: insets.top + BAR }]}>
        <View style={StyleSheet.absoluteFill} pointerEvents="none" onLayout={event => { setWidth(event.nativeEvent.layout.width); onHeroLayout(event); }} />
        <View style={s.heroWords}>
          <TiltHeading key={tag} accent={tag} size={size} color={brand.paper} />
          <View style={s.heroFoot}>
            <Text style={s.count}>
              {meta.usageCount.toLocaleString()} {meta.usageCount === 1 ? 'post' : 'posts'}
            </Text>
            <Pressable
              style={({ pressed }) => [s.followBtn, following && s.followBtnActive, pressed && s.pressed]}
              onPress={() => { void handleFollow(); }}
              accessibilityRole="button"
              accessibilityLabel={following ? 'Following' : 'Follow'}
              accessibilityState={{ selected: following, busy: followBusy, disabled: followBusy }}
              disabled={followBusy}
            >
              {followBusy
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <Text style={s.followBtnText}>
                    {following ? 'Following' : 'Follow'}
                  </Text>
              }
            </Pressable>
          </View>
        </View>
      </CityPhoto>

      {/* Kinds of content */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={s.tabRow}
        style={s.tabScroll}
      >
        {TABS.map(({ key, label }) => (
          <Pressable
            key={key}
            style={({ pressed }) => [s.tab, pressed && s.pressed]}
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === key }} {...webState({ selected: activeTab === key }, 'tab')}
            onPress={() => setActiveTab(key)}
          >
            <Text style={[s.tabText, activeTab === key && s.tabTextActive]}>{label}</Text>
            <View style={[s.tabMark, activeTab === key && s.tabMarkActive]} />
          </Pressable>
        ))}
      </ScrollView>

      {/* Where from */}
      <View style={s.scopeRow}>
        {SCOPES.map(({ key, label }) => (
          <Pressable
            key={key}
            style={({ pressed }) => [s.scopePill, scope === key && s.scopePillActive, pressed && s.pressed]}
            accessibilityRole="button"
            accessibilityState={{ selected: scope === key }} {...webState({ selected: scope === key })}
            onPress={() => setScope(key)}
          >
            <Text style={[s.scopePillText, scope === key && s.scopePillTextActive]}>
              {label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );

  return (
    <View style={s.container}>
      <FrontStatusBar style={past ? 'dark' : 'light'} />
      {/* Stays while the page scrolls: over the photograph three round buttons, after it a white bar. Before the list, which has no end: the way back is reached first. */}
      <View style={[s.bar, past && s.barPast, { paddingTop: insets.top + 6 }]} pointerEvents="box-none">
        <RoundBack onPress={leave} past={past} />
        <Text style={s.barTitle} numberOfLines={1} aria-hidden accessibilityElementsHidden importantForAccessibility="no">{past ? tag : ''}</Text>
        <View style={[s.round, past && s.roundPast]}><SaveButton entityType="hashtag" entityId={meta.id} size={22} tint={brand.ink} /></View>
        <Pressable
          onPress={handleReport} hitSlop={4} disabled={reportBusy} style={({ pressed }) => [s.round, past && s.roundPast, pressed && s.pressed]}
          accessibilityRole="button" accessibilityLabel="Report hashtag"
          accessibilityState={{ disabled: reportBusy, busy: reportBusy }}
        >
          {reportBusy ? <ActivityIndicator size="small" color={brand.ink} /> : <Flag size={21} strokeWidth={2.2} color={brand.ink} />}
        </Pressable>
      </View>

      <FlatList
        data={feedLoading || feedError ? NOTHING : items}
        keyExtractor={(item) => `${item.type}-${item.id}`}
        renderItem={({ item, index }) => <FeedRow item={item} position={index + 1} />}
        contentContainerStyle={s.list}
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        ListHeaderComponent={top}
        onEndReached={() => {
          // The list stays mounted while it is empty: a page that failed is asked for again by "Try again" only.
          if (hasMore && !loadingMore && !feedLoading && !feedError && cursor) {
            loadFeed(activeTab, scope, cursor);
          }
        }}
        onEndReachedThreshold={0.4}
        ListFooterComponent={
          <>
            {loadingMore ? (
              <View style={s.footerLoader}>
                <ActivityIndicator accessible size="small" color={brand.ink} accessibilityLabel="Loading more" />
              </View>
            ) : null}
            <NavBarFiller />
          </>
        }
        ListEmptyComponent={
          feedLoading ? <FeedSkeleton /> : feedError ? (
            <View style={s.failed}>
              <Text style={s.errorText}>{feedError}</Text>
              <RoundAction tone="ink" label="Try again" onPress={() => { void loadFeed(activeTab, scope); }} style={s.retry} />
            </View>
          ) : (
            <EmptyState icon={Hash} title={`No ${activeTab} content yet`} description={`Be the first to use #${meta.slug} in a post.`} />
          )
        }
      />
    </View>
  );
}

const SCENE: SceneName = 'crowd';
/** The row of round buttons at the top, under the clock. */
const BAR = 60;
const NOTHING: FeedItem[] = [];
const heroHeight = (height: number) => Math.max(320, Math.min(440, height * 0.44));

function RoundBack({ onPress, past }: { onPress: () => void; past?: boolean }) {
  return (
    <Pressable onPress={onPress} hitSlop={4} style={({ pressed }) => [s.round, past && s.roundPast, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel="Back">
      <ArrowLeft size={23} strokeWidth={2.3} color={brand.ink} />
    </Pressable>
  );
}

/** Two posts on their way. */
function FeedSkeleton() {
  return (
    <View style={s.skeleton} accessible accessibilityLabel="Loading posts">
      {[0, 1].map((at) => (
        <View key={at} style={s.skeletonPost}>
          <ShimmerBox width="100%" height={260} borderRadius={corner.tile} />
          <ShimmerBox width="46%" height={18} borderRadius={9} />
          <ShimmerBox width="82%" height={18} borderRadius={9} />
        </View>
      ))}
    </View>
  );
}

// ── Feed row styles ─────────────────────────────────────────────────────────────

const fr = StyleSheet.create({
  edge: { paddingHorizontal: 20 },
  post: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 24, gap: 14 },
  postPhoto: { width: '100%', aspectRatio: 1.08, borderRadius: corner.tile, backgroundColor: brand.ink },
  postBody: { gap: 8, paddingHorizontal: 6 },
  authorRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 11 },
  face: { backgroundColor: brand.tint },
  authorName: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.ink, flexShrink: 1 },
  meta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  postContent: { fontSize: 19, lineHeight: 26, letterSpacing: -0.4, fontWeight: '500', color: brand.ink },
  /** A post without a picture is its words. */
  postWords: { ...voice.section, color: brand.ink },
  statRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7 },
  stat: { ...voice.button, color: brand.ink, fontVariant: ['tabular-nums'] },
  secondStat: { marginLeft: 14 },

  row: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 92, paddingHorizontal: 20, paddingVertical: 10 },
  rowInfo: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { ...voice.card, color: brand.ink },
  rowSub: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  placePhoto: { width: 96, height: 96, borderRadius: 20, backgroundColor: brand.ink },
  sign: { width: 64, height: 46, alignItems: 'center', justifyContent: 'center' },

  event: { minHeight: 108, marginHorizontal: 16, marginBottom: 12, flexDirection: 'row', alignItems: 'center', borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  stub: { width: 82, alignItems: 'center', paddingVertical: 14, paddingLeft: 6 },
  stubDay: { ...displayText(40), color: brand.paper, fontVariant: ['tabular-nums'] },
  stubMonth: { ...voice.button, color: brand.accent },
  eventWords: { flex: 1, minWidth: 0, paddingVertical: 16, paddingLeft: 12, paddingRight: 18, gap: 4 },
  eventTitle: { ...voice.card, color: brand.paper },
  eventMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk },

  trip: { minHeight: 190, marginHorizontal: 16, marginBottom: 12, borderRadius: corner.tile, overflow: 'hidden', justifyContent: 'flex-end', padding: 18, gap: 3, backgroundColor: brand.ink },
  tripTitle: { ...voice.section, color: brand.paper },
  tripMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, fontWeight: '600', color: brand.paper },
});

// ── Screen styles ──────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  container: { flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center', backgroundColor: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },

  hero: { justifyContent: 'flex-end', borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  heroWords: { paddingHorizontal: 24, paddingBottom: 24, paddingTop: 20, gap: 14 },
  heroFoot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 16, rowGap: 12 },
  count: { ...voice.card, color: brand.paper, fontVariant: ['tabular-nums'] },
  followBtn: { minHeight: 54, minWidth: 138, alignItems: 'center', justifyContent: 'center', borderRadius: 27, paddingHorizontal: 26, paddingVertical: 13, backgroundColor: brand.orange },
  followBtnActive: { backgroundColor: brand.paper },
  followBtnText: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.ink },

  bar: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 5, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingBottom: 8 },
  barPast: { backgroundColor: brand.paper },
  barTitle: { ...voice.card, flex: 1, color: brand.ink },
  round: { width: avatar.s46, height: avatar.s46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  roundPast: { backgroundColor: brand.soft },

  tabScroll: { flexGrow: 0, flexShrink: 0, marginTop: 16 },
  tabRow: { paddingHorizontal: 20, gap: 20 },
  tab: { minHeight: 46, minWidth: 44, justifyContent: 'center', gap: 4 },
  tabText: { ...voice.card, color: brand.secondary },
  tabTextActive: { color: brand.ink },
  tabMark: { height: 4, borderRadius: 2 },
  tabMarkActive: { backgroundColor: brand.orange },

  scopeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 18 },
  scopePill: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 17, backgroundColor: brand.soft },
  scopePillActive: { backgroundColor: brand.ink },
  scopePillText: { ...voice.button, fontSize: 15, color: brand.ink },
  scopePillTextActive: { color: brand.paper },

  list: { flexGrow: 1, paddingBottom: 32 },
  skeleton: { paddingHorizontal: 16, paddingTop: 8, gap: 26 },
  skeletonPost: { gap: 12 },
  failed: { paddingHorizontal: 24, paddingVertical: 28, gap: 18, alignItems: 'flex-start' },
  errorText: { ...voice.section, color: brand.ink },
  retry: { minHeight: 54, borderRadius: 27, paddingHorizontal: 28 },
  footerLoader: { paddingVertical: 24, alignItems: 'center' },
});
